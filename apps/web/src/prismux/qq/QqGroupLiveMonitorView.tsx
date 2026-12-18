/* oxlint-disable prismux/no-untranslated-copy -- Prismux QQBOT live group chat monitor view (standalone inner-stage workbench + embedded plugin tab) */
import { useNavigate } from "@tanstack/react-router";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CornerUpLeftIcon,
  FileTextIcon,
  FilmIcon,
  ForwardIcon,
  ImageIcon,
  Loader2Icon,
  LockIcon,
  Maximize2Icon,
  MessageSquareIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SmileIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useNavigateToMainApp } from "../../components/sidebar/mainAppLocation";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { SidebarInset } from "../../components/ui/sidebar";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import {
  PrismuxStageFrame,
  useWorkspaceTopbarPortal,
} from "../../components/workspace/WorkspaceTopbarPortalContext";
import { cn } from "../../lib/utils";
import { AgentBrandLogo } from "../agentBrand";
import { ChiefSecretaryAvatar, useChiefAvatarSrc } from "../ChiefSecretaryAvatar";
import { prismuxDaemonClient } from "../daemonClient";
import { ContinuityPillGroup } from "../motion/ContinuityMotion";
import { useOptionalPrismuxRuntime } from "../PrismuxRuntimeProvider";
import {
  filterRedundantMediaTags,
  formatQqPlainPreview,
  formatQqProviderBadgeName,
  parseQqDisplaySegments,
  type QqDisplaySegment,
} from "./qqMessageFormat";

const API_BASE = "/v1/plugins/runtime/qq";
const STORAGE_SIDEBAR_WIDTH_KEY = "prismux:qq-monitor:sidebar-width";
const STORAGE_CONTENT_WIDTH_KEY = "prismux:qq-monitor:content-width";

const MIN_SIDEBAR_WIDTH = 196;
const MAX_SIDEBAR_WIDTH = 420;
const DEFAULT_STANDALONE_SIDEBAR_WIDTH = 276;
const DEFAULT_EMBEDDED_SIDEBAR_WIDTH = 232;

const MIN_CONTENT_WIDTH = 620;
const MAX_CONTENT_WIDTH = 1680;

export type QqGroupFeedFilter = "all" | "replies" | "skipped";

export interface QqGroupFeedGroupSummaryView {
  readonly groupId: string;
  readonly groupName?: string;
  readonly authorized: boolean;
  readonly messageCount: number;
  readonly repliedCount: number;
  readonly lastMessageAt: number | null;
  readonly lastReplyAt: number | null;
  readonly lastDirection: "inbound" | "outbound" | null;
  readonly lastSenderName: string | null;
  readonly lastPreview: string | null;
}

export interface QqGroupFeedEntryView {
  readonly id: string;
  readonly groupId: string;
  readonly groupName?: string;
  readonly timestamp: number;
  readonly direction: "inbound" | "outbound";
  readonly messageId?: string;
  readonly senderId: string;
  readonly senderName: string;
  readonly senderRole?: "owner" | "admin" | "member" | "bot";
  readonly isOwner: boolean;
  readonly text: string;
  readonly mediaTags?: readonly string[];
  readonly mentionsBot?: boolean;
  readonly quotedFromBot?: boolean;
  readonly replyToMessageId?: string;
  readonly outcome?:
    | "pending"
    | "replied"
    | "playful_refusal"
    | "skipped_not_allowed"
    | "skipped_no_trigger"
    | "skipped_cooldown"
    | "skipped_quiet_hours"
    | "skipped_blacklisted_bot"
    | "skipped_stale_cancel"
    | "skipped_rate_limit"
    | "silent"
    | "error";
  readonly triggerReason?: string;
  readonly origin?:
    | "auto_group_sandbox"
    | "owner_chief_async"
    | "playful_refusal"
    | "manual_desktop";
  readonly deliveryMode?: string;
  readonly segmentCount?: number;
  readonly detail?: string;
}

export interface QqGroupComplianceView {
  readonly effectiveProvider: string;
  readonly effectiveModel?: string;
  readonly isPersonalSubscription: boolean;
  readonly isGooglePersonalSubscription: boolean;
  readonly ownerOnlyLockRequired: boolean;
  readonly canAddOtherResponders: boolean;
  readonly multiUserBlockedReason?: string;
  readonly summary: string;
}

export interface QqGroupLiveMonitorViewProps {
  readonly standalone?: boolean;
  readonly daemonRequestJson?: <T>(path: string, init?: RequestInit) => Promise<T>;
  readonly initialGroupId?: string;
}

function readStoredNumber(key: string, min: number, max: number): number | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed)) return null;
    return Math.round(Math.min(max, Math.max(min, parsed)));
  } catch {
    return null;
  }
}

function writeStoredNumber(key: string, value: number | null): void {
  try {
    if (typeof window === "undefined") return;
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, String(Math.round(value)));
    }
  } catch {
    // Non-fatal in private browsing or locked storage.
  }
}

function formatShortTime(ts: number | null | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit",
      });
    }
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function formatDetailedTime(ts: number | null | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  try {
    const d = new Date(ts);
    return d.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

function formatFullTimestamp(ts: number | null | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  try {
    return new Date(ts).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return "";
  }
}

function formatDividerLabel(ts: number): string {
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    if (sameDay) {
      return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
    }
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/**
 * Only returns compact, high-signal governance tags so ordinary passive group chatter
 * stays visually calm instead of flooding every row with repetitive muted status boxes.
 */
function resolveHighSignalOutcomeBadge(
  outcome: QqGroupFeedEntryView["outcome"],
  triggerReason?: string,
): {
  readonly label: string;
  readonly tone: "success" | "warning" | "info" | "destructive" | "subtle";
} | null {
  if (!outcome || outcome === "skipped_no_trigger") return null;
  const triggerSuffix =
    triggerReason === "at_mention"
      ? " · @"
      : triggerReason === "keyword_match"
        ? " · 词"
        : triggerReason === "random_chime"
          ? " · 接茬"
          : "";
  switch (outcome) {
    case "replied":
      return { label: `已回复${triggerSuffix}`, tone: "success" };
    case "playful_refusal":
      return { label: "俏皮婉拒", tone: "warning" };
    case "pending":
      return { label: "思考中…", tone: "info" };
    case "skipped_not_allowed":
      return { label: "非白名单", tone: "subtle" };
    case "skipped_cooldown":
      return { label: "冷却跳过", tone: "subtle" };
    case "skipped_quiet_hours":
      return { label: "夜间静音", tone: "subtle" };
    case "skipped_blacklisted_bot":
      return { label: "防互回", tone: "subtle" };
    case "skipped_stale_cancel":
      return { label: "已跳过旧话", tone: "subtle" };
    case "skipped_rate_limit":
      return { label: "频控保护", tone: "warning" };
    case "silent":
      return { label: "潜水", tone: "subtle" };
    case "error":
      return { label: "回复异常", tone: "destructive" };
  }
}

function resolveOriginTag(origin: QqGroupFeedEntryView["origin"]): {
  readonly label: string;
  readonly tone: "success" | "warning" | "info";
} {
  switch (origin) {
    case "owner_chief_async":
      return { label: "主人主线", tone: "success" };
    case "playful_refusal":
      return { label: "俏皮婉拒 · 0 Token", tone: "warning" };
    case "manual_desktop":
      return { label: "桌面代发", tone: "info" };
    case "auto_group_sandbox":
    default:
      return { label: "群聊沙箱", tone: "success" };
  }
}

function renderTagIcon(icon: Extract<QqDisplaySegment, { kind: "tag" }>["icon"]) {
  switch (icon) {
    case "image":
      return <ImageIcon className="size-3.5 shrink-0 opacity-80" />;
    case "face":
      return <SmileIcon className="size-3.5 shrink-0 opacity-80" />;
    case "audio":
      return <MicIcon className="size-3.5 shrink-0 opacity-80" />;
    case "video":
      return <FilmIcon className="size-3.5 shrink-0 opacity-80" />;
    case "reply":
      return <CornerUpLeftIcon className="size-3.5 shrink-0 opacity-80" />;
    case "forward":
      return <ForwardIcon className="size-3.5 shrink-0 opacity-80" />;
    case "file":
      return <FileTextIcon className="size-3.5 shrink-0 opacity-80" />;
  }
}

function RichQqMessageBody({
  text,
  botQqId,
  botName,
  isOutbound,
}: {
  readonly text: string;
  readonly botQqId?: string | null;
  readonly botName?: string | null;
  readonly isOutbound: boolean;
}) {
  const segments = parseQqDisplaySegments(text, { botQqId, botName });
  if (segments.length === 0) {
    return <span className="italic opacity-60">（空消息）</span>;
  }
  const onlyMediaTags = segments.every(
    (seg) => seg.kind === "tag" || (seg.kind === "text" && seg.text.trim().length === 0),
  );
  return (
    <span className={cn(onlyMediaTags && "inline-flex flex-wrap items-center gap-1.5")}>
      {segments.map((seg, idx) => {
        if (seg.kind === "text") {
          return <span key={idx}>{seg.text}</span>;
        }
        if (seg.kind === "mention") {
          return (
            <span
              key={idx}
              className={cn(
                "mx-0.5 inline-flex items-center rounded-md px-1.5 py-0.5 text-[12px] font-medium align-baseline",
                seg.isBot
                  ? isOutbound
                    ? "bg-primary/20 text-foreground"
                    : "bg-primary/14 text-primary"
                  : "bg-foreground/8 text-foreground",
              )}
            >
              {seg.label}
            </span>
          );
        }
        return (
          <span
            key={idx}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/55 px-2 py-0.5 text-[12px] font-medium text-muted-foreground align-middle",
              !onlyMediaTags && "mx-0.5",
            )}
          >
            {renderTagIcon(seg.icon)}
            <span>{seg.label}</span>
          </span>
        );
      })}
    </span>
  );
}

const AVATAR_GRADIENTS = [
  "from-emerald-500/22 to-teal-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25",
  "from-sky-500/22 to-indigo-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25",
  "from-violet-500/22 to-fuchsia-500/12 text-violet-700 dark:text-violet-300 border-violet-500/25",
  "from-amber-500/22 to-orange-500/12 text-amber-700 dark:text-amber-300 border-amber-500/25",
  "from-rose-500/22 to-pink-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25",
] as const;

function resolveAvatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length]!;
}

/**
 * Renders live QQ group / user avatars via Daemon's zero-SSRF disk-cached proxy
 * (`/v1/plugins/runtime/qq/avatar`) with zero-flash gradient-initial fallback.
 */
const QqEntityAvatar = memo(function QqEntityAvatar({
  type,
  id,
  name,
  size = 36,
  shape = "circle",
  isOwner = false,
  className,
}: {
  readonly type: "group" | "user";
  readonly id?: string | null;
  readonly name: string;
  readonly size?: number;
  readonly shape?: "circle" | "rounded";
  readonly isOwner?: boolean;
  readonly className?: string;
}) {
  const avatarUrl = id ? prismuxDaemonClient.buildQqAvatarUrl(type, id) : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);

  const showImg = Boolean(avatarUrl && failedUrl !== avatarUrl);
  const isLoaded = Boolean(avatarUrl && loadedUrl === avatarUrl);
  const initial = (name.trim() || id || "?").slice(0, 1).toUpperCase();
  const radiusClass = shape === "rounded" ? "rounded-xl" : "rounded-full";

  return (
    <div
      data-pmx-qq-avatar-type={type}
      data-pmx-qq-avatar-id={id ?? ""}
      style={{ width: size, height: size }}
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden border bg-gradient-to-br select-none",
        radiusClass,
        isOwner
          ? "border-emerald-500/45 from-emerald-500/22 to-teal-500/12 text-emerald-700 ring-2 ring-emerald-500/20 dark:text-emerald-300"
          : resolveAvatarGradient(id || name),
        className,
      )}
    >
      <span
        className={cn(
          "font-semibold transition-opacity duration-200",
          size >= 38 ? "text-sm" : size >= 30 ? "text-xs" : "text-[11px]",
          showImg && isLoaded ? "opacity-0" : "opacity-100",
        )}
      >
        {initial}
      </span>
      {showImg && avatarUrl ? (
        <img
          src={avatarUrl}
          alt={name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => setLoadedUrl(avatarUrl)}
          onError={() => setFailedUrl(avatarUrl)}
          className={cn(
            "absolute inset-0 size-full object-cover transition-opacity duration-200",
            isLoaded ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}
    </div>
  );
});

export const QqGroupLiveMonitorView = memo(function QqGroupLiveMonitorView({
  standalone = false,
  daemonRequestJson: daemonRequestJsonProp,
  initialGroupId,
}: QqGroupLiveMonitorViewProps) {
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const topbarPortal = useWorkspaceTopbarPortal();
  const runtime = useOptionalPrismuxRuntime();
  const chiefAvatar = useChiefAvatarSrc();

  const requestJson = useCallback(
    async <T,>(path: string, init?: RequestInit): Promise<T> => {
      if (daemonRequestJsonProp) {
        return daemonRequestJsonProp<T>(path, init);
      }
      return prismuxDaemonClient.requestJson<T>(path, init);
    },
    [daemonRequestJsonProp],
  );

  const [groups, setGroups] = useState<QqGroupFeedGroupSummaryView[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>(initialGroupId ?? "");
  const [botQqId, setBotQqId] = useState<string | null>(null);
  const [compliance, setCompliance] = useState<QqGroupComplianceView | null>(null);
  const [messages, setMessages] = useState<QqGroupFeedEntryView[]>([]);
  const [filter, setFilter] = useState<QqGroupFeedFilter>("all");
  const [groupSearchText, setGroupSearchText] = useState("");
  const [searchText, setSearchText] = useState("");
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [pluginUnavailableReason, setPluginUnavailableReason] = useState<string | null>(null);
  const [draftMessage, setDraftMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);

  // Resizable sidebar width + optional resizable chat reading width (null = 100% adaptive)
  const defaultSidebarWidth = standalone
    ? DEFAULT_STANDALONE_SIDEBAR_WIDTH
    : DEFAULT_EMBEDDED_SIDEBAR_WIDTH;
  const [sidebarWidth, setSidebarWidth] = useState<number>(
    () =>
      readStoredNumber(STORAGE_SIDEBAR_WIDTH_KEY, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH) ??
      defaultSidebarWidth,
  );
  const [contentMaxWidth, setContentMaxWidth] = useState<number | null>(() =>
    readStoredNumber(STORAGE_CONTENT_WIDTH_KEY, MIN_CONTENT_WIDTH, MAX_CONTENT_WIDTH),
  );
  const [resizingTarget, setResizingTarget] = useState<"sidebar" | "content" | null>(null);

  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const chatStageRef = useRef<HTMLElement | null>(null);
  const lastBottomMessageIdRef = useRef<string | null>(null);
  const groupsInFlightRef = useRef(false);
  const messagesInFlightRef = useRef(false);
  const activeResizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      activeResizeCleanupRef.current?.();
      activeResizeCleanupRef.current = null;
    },
    [],
  );

  const loadGroups = useCallback(
    async (silent = false) => {
      if (silent && groupsInFlightRef.current) return;
      groupsInFlightRef.current = true;
      if (!silent) setLoadingGroups(true);
      try {
        const res = await requestJson<{
          ok?: boolean;
          groups?: QqGroupFeedGroupSummaryView[];
          botQqId?: string;
          compliance?: QqGroupComplianceView;
        }>(`${API_BASE}/group-feed/groups`);
        const nextGroups = Array.isArray(res?.groups) ? res.groups : [];
        setGroups((prev) =>
          JSON.stringify(prev) === JSON.stringify(nextGroups) ? prev : nextGroups,
        );
        if (typeof res?.botQqId === "string" && res.botQqId.trim()) {
          const nextBot = res.botQqId.trim();
          setBotQqId((prev) => (prev === nextBot ? prev : nextBot));
        }
        if (res?.compliance?.effectiveProvider) {
          const nextCompliance = res.compliance;
          setCompliance((prev) =>
            JSON.stringify(prev) === JSON.stringify(nextCompliance) ? prev : nextCompliance,
          );
        }
        setPluginUnavailableReason((prev) => (prev === null ? prev : null));
        setSelectedGroupId((prev) => {
          if (prev && nextGroups.some((g) => g.groupId === prev)) return prev;
          if (initialGroupId && nextGroups.some((g) => g.groupId === initialGroupId)) {
            return initialGroupId;
          }
          return nextGroups[0]?.groupId ?? prev;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setPluginUnavailableReason(msg);
      }
      groupsInFlightRef.current = false;
      if (!silent) setLoadingGroups(false);
    },
    [initialGroupId, requestJson],
  );

  const loadMessages = useCallback(
    async (groupId: string, activeFilter: QqGroupFeedFilter, silent = false) => {
      if (!groupId) {
        setMessages([]);
        return;
      }
      if (silent && messagesInFlightRef.current) return;
      messagesInFlightRef.current = true;
      if (!silent) setLoadingMessages(true);
      try {
        const query = new URLSearchParams({
          groupId,
          limit: "200",
          filter: activeFilter,
        });
        const res = await requestJson<{
          ok?: boolean;
          messages?: QqGroupFeedEntryView[];
        }>(`${API_BASE}/group-feed/messages?${query.toString()}`);
        const nextMessages = Array.isArray(res?.messages) ? res.messages : [];
        setMessages((prev) => {
          if (
            prev.length === nextMessages.length &&
            prev.at(-1)?.id === nextMessages.at(-1)?.id &&
            prev.at(-1)?.outcome === nextMessages.at(-1)?.outcome &&
            JSON.stringify(prev) === JSON.stringify(nextMessages)
          ) {
            return prev;
          }
          return nextMessages;
        });
        setPluginUnavailableReason((prev) => (prev === null ? prev : null));
      } catch (err) {
        if (!silent) {
          toastManager.add({
            type: "error",
            title: "拉取群聊实况失败",
            description: err instanceof Error ? err.message : String(err),
          });
        }
      }
      messagesInFlightRef.current = false;
      if (!silent) setLoadingMessages(false);
    },
    [requestJson],
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- loads QQ group list on mount
  useEffect(() => {
    void loadGroups(false);
  }, [loadGroups]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- loads messages when group or filter changes
  useEffect(() => {
    if (!selectedGroupId) {
      setMessages([]);
      return;
    }
    void loadMessages(selectedGroupId, filter, false);
  }, [filter, loadMessages, selectedGroupId]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- live 3-second polling timer when enabled
  useEffect(() => {
    if (!autoRefresh) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible" || runtime?.occluded) return;
      void loadGroups(true);
      if (selectedGroupId) {
        void loadMessages(selectedGroupId, filter, true);
      }
    }, 3_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, filter, loadGroups, loadMessages, runtime?.occluded, selectedGroupId]);

  // Keep timeline pinned near bottom when new messages stream in
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- scrolls timeline smoothly when new bottom entry arrives
  useEffect(() => {
    const el = feedScrollRef.current;
    const newestId = messages.at(-1)?.id ?? null;
    if (!el || !newestId || newestId === lastBottomMessageIdRef.current) return;
    const wasNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 180;
    const isInitialLoad = lastBottomMessageIdRef.current === null;
    lastBottomMessageIdRef.current = newestId;
    if (isInitialLoad || wasNearBottom) {
      window.requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  }, [messages]);

  // Reset bottom tracker when switching groups
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- resets scroll anchor on group change
  useEffect(() => {
    lastBottomMessageIdRef.current = null;
  }, [selectedGroupId]);

  // Drag handle: resize left sidebar width
  const handleSidebarResizeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    activeResizeCleanupRef.current?.();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    setResizingTarget("sidebar");

    const onMove = (moveEvt: PointerEvent) => {
      const next = Math.round(
        Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, startWidth + (moveEvt.clientX - startX)),
        ),
      );
      setSidebarWidth(next);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      if (activeResizeCleanupRef.current === cleanup) {
        activeResizeCleanupRef.current = null;
      }
    };
    const onUp = (upEvt: PointerEvent) => {
      const finalWidth = Math.round(
        Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, startWidth + (upEvt.clientX - startX)),
        ),
      );
      setSidebarWidth(finalWidth);
      writeStoredNumber(STORAGE_SIDEBAR_WIDTH_KEY, finalWidth);
      setResizingTarget(null);
      cleanup();
    };
    const onCancel = () => {
      setResizingTarget(null);
      cleanup();
    };

    activeResizeCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  // Drag handle: symmetrically resize chat reading width (left/right edges of message column)
  const handleContentResizeStart =
    (edge: "left" | "right") => (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      activeResizeCleanupRef.current?.();
      const stageWidth = chatStageRef.current?.clientWidth ?? 1120;
      const availableWidth = Math.max(MIN_CONTENT_WIDTH, stageWidth - 48);
      const startX = event.clientX;
      const startWidth =
        contentMaxWidth !== null ? Math.min(contentMaxWidth, availableWidth) : availableWidth;
      setResizingTarget("content");

      const computeNext = (clientX: number): number | null => {
        const delta = edge === "right" ? clientX - startX : startX - clientX;
        const proposed = Math.round(startWidth + delta * 2);
        if (proposed >= availableWidth - 20) {
          return null; // Snap cleanly back to 100% adaptive full width
        }
        return Math.max(MIN_CONTENT_WIDTH, Math.min(MAX_CONTENT_WIDTH, proposed));
      };

      const onMove = (moveEvt: PointerEvent) => {
        setContentMaxWidth(computeNext(moveEvt.clientX));
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (activeResizeCleanupRef.current === cleanup) {
          activeResizeCleanupRef.current = null;
        }
      };
      const onUp = (upEvt: PointerEvent) => {
        const finalWidth = computeNext(upEvt.clientX);
        setContentMaxWidth(finalWidth);
        writeStoredNumber(STORAGE_CONTENT_WIDTH_KEY, finalWidth);
        setResizingTarget(null);
        cleanup();
      };
      const onCancel = () => {
        setResizingTarget(null);
        cleanup();
      };

      activeResizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    };

  const resetContentWidth = () => {
    setContentMaxWidth(null);
    writeStoredNumber(STORAGE_CONTENT_WIDTH_KEY, null);
  };

  const filteredGroups = useMemo(() => {
    const q = groupSearchText.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.groupId.toLowerCase().includes(q) ||
        (g.groupName ?? "").toLowerCase().includes(q) ||
        (g.lastPreview ?? "").toLowerCase().includes(q),
    );
  }, [groupSearchText, groups]);

  const activeGroup = useMemo(
    () => groups.find((g) => g.groupId === selectedGroupId) ?? null,
    [groups, selectedGroupId],
  );

  const botDisplayName = runtime?.chiefSlot.secretaryName?.trim() || "主秘书";

  const visibleMessages = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) =>
        m.text.toLowerCase().includes(q) ||
        m.senderName.toLowerCase().includes(q) ||
        m.senderId.toLowerCase().includes(q) ||
        (m.detail ?? "").toLowerCase().includes(q),
    );
  }, [messages, searchText]);

  const handleManualSend = async () => {
    const trimmed = draftMessage.trim();
    if (!selectedGroupId || !trimmed || sending) return;
    setSending(true);
    try {
      const res = await requestJson<{ ok?: boolean; error?: string }>(
        `${API_BASE}/group-feed/send`,
        {
          method: "POST",
          body: JSON.stringify({ groupId: selectedGroupId, text: trimmed }),
        },
      );
      if (res?.ok === false) {
        toastManager.add({
          type: "error",
          title: "发送到群聊失败",
          description: res.error ?? "请确认 OneBot 连接在线",
        });
      } else {
        setDraftMessage("");
        await Promise.all([loadMessages(selectedGroupId, filter, true), loadGroups(true)]);
      }
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "发送到群聊失败",
        description: err instanceof Error ? err.message : String(err),
      });
    }
    setSending(false);
  };

  const handleClearCurrentGroup = async () => {
    if (!selectedGroupId || clearing) return;
    setClearing(true);
    try {
      await requestJson(`${API_BASE}/group-feed/clear`, {
        method: "POST",
        body: JSON.stringify({ groupId: selectedGroupId }),
      });
      setMessages([]);
      await loadGroups(true);
      toastManager.add({
        type: "success",
        title: `已清空群 ${activeGroup?.groupName || selectedGroupId} 本地实况视图`,
      });
    } catch (err) {
      toastManager.add({
        type: "error",
        title: "清空群聊实况失败",
        description: err instanceof Error ? err.message : String(err),
      });
    }
    setClearing(false);
  };

  const openQqGovernanceSettings = () => {
    void navigate({
      to: "/settings/plugin/$pluginId",
      params: { pluginId: "qq" },
      hash: "group-sandbox",
    });
  };

  const openChiefMemorySettings = () => {
    void navigate({ to: "/settings/memory" });
  };

  const openStandaloneMonitor = () => {
    void navigate({ to: "/qq-groups" });
  };

  const compliancePill = compliance ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-testid="qq-group-compliance-pill"
            data-pmx-work-panel-control="1"
            onClick={openChiefMemorySettings}
            className={cn(
              "hidden h-7 max-w-64 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors md:inline-flex",
              compliance.ownerOnlyLockRequired
                ? "border-emerald-500/30 bg-emerald-500/10 text-foreground hover:bg-emerald-500/16"
                : "border-border/60 bg-card/70 text-foreground hover:bg-card",
            )}
          />
        }
      >
        <AgentBrandLogo provider={compliance.effectiveProvider} size={13} />
        {compliance.ownerOnlyLockRequired ? (
          <LockIcon className="size-3 shrink-0 text-emerald-500 dark:text-emerald-400" />
        ) : (
          <ShieldCheckIcon className="size-3 shrink-0 text-emerald-500 dark:text-emerald-400" />
        )}
        <span className="truncate">
          {formatQqProviderBadgeName(compliance.effectiveProvider)} ·{" "}
          {compliance.ownerOnlyLockRequired ? "仅回复主人" : "合规引擎"}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom" sideOffset={6} className="max-w-xs text-xs">
        {compliance.summary}
      </TooltipPopup>
    </Tooltip>
  ) : null;

  const liveSyncButton = (
    <button
      type="button"
      data-pmx-work-panel-control="1"
      onClick={() => setAutoRefresh((prev) => !prev)}
      title={autoRefresh ? "暂停 3 秒自动同步" : "开启 3 秒自动同步"}
      className={cn(
        "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition-colors",
        autoRefresh
          ? "border-emerald-500/30 bg-emerald-500/10 text-foreground hover:bg-emerald-500/16"
          : "border-border/60 bg-card/70 text-muted-foreground hover:text-foreground",
      )}
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          autoRefresh ? "animate-pulse bg-emerald-400" : "bg-muted-foreground/50",
        )}
      />
      <span>{autoRefresh ? "实时" : "暂停"}</span>
      {autoRefresh ? (
        <PauseIcon className="size-2.5 opacity-65" />
      ) : (
        <PlayIcon className="size-2.5 opacity-65" />
      )}
    </button>
  );

  const contentColumnStyle =
    contentMaxWidth !== null ? { maxWidth: `${contentMaxWidth}px` } : undefined;

  const monitorSurface = (
    <div
      data-testid="qq-group-live-monitor"
      data-pmx-qq-monitor-mode={standalone ? "standalone" : "embedded"}
      style={
        standalone
          ? undefined
          : {
              height: "clamp(540px, 68vh, 720px)",
              maxHeight: "76vh",
            }
      }
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden",
        resizingTarget !== null && "select-none",
        standalone ? "flex-1" : "pmx-step-card w-full flex-none rounded-2xl",
      )}
    >
      {/* Standalone Mode Only: Crisp Single-Row Topbar matching WorkspaceBoardPage & ScheduledTasksPage */}
      {standalone ? (
        <header className="flex h-12 flex-none items-center justify-between gap-3 border-b border-border/55 px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/14 text-primary">
              <MessageSquareIcon className="size-4" aria-hidden="true" />
            </span>
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-[14px] font-semibold tracking-tight text-foreground">
                QQ 群聊实况
              </h1>
              <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-border/55 bg-muted/60 px-1.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                {groups.length} 群
              </span>
            </div>
            {compliancePill}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {contentMaxWidth !== null ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost-muted"
                      onClick={resetContentWidth}
                      className="font-mono text-[11px] tabular-nums"
                    />
                  }
                >
                  {contentMaxWidth}px · 还原自适应
                </TooltipTrigger>
                <TooltipPopup side="bottom" sideOffset={6}>
                  恢复消息区 100% 屏幕自适应宽度
                </TooltipPopup>
              </Tooltip>
            ) : null}

            {liveSyncButton}

            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              disabled={loadingGroups || loadingMessages}
              aria-label="立即刷新群聊实况"
              title="立即刷新"
              onClick={() => {
                void loadGroups(false);
                if (selectedGroupId) void loadMessages(selectedGroupId, filter, false);
              }}
            >
              <RefreshCwIcon
                className={cn("size-3.5", (loadingGroups || loadingMessages) && "animate-spin")}
              />
            </Button>

            <Button
              type="button"
              size="xs"
              variant="outline"
              data-pmx-work-panel-control="1"
              onClick={openQqGovernanceSettings}
            >
              <Settings2Icon className="size-3.5" />
              治理设置
            </Button>

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm"
                    data-testid="qq-groups-close-button"
                    aria-label="返回工作台"
                    onClick={() => void navigateToMainApp()}
                  />
                }
              >
                <XIcon className="size-4" />
              </TooltipTrigger>
              <TooltipPopup side="bottom" sideOffset={6}>
                返回工作台
              </TooltipPopup>
            </Tooltip>
          </div>
        </header>
      ) : null}

      {pluginUnavailableReason ? (
        <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-warning/35 bg-warning/10 px-4 py-2 text-xs text-warning-foreground">
          <span>无法读取 QQ 群聊实况：{pluginUnavailableReason}</span>
          {standalone ? (
            <Button size="xs" variant="warning-outline" onClick={openQqGovernanceSettings}>
              前往检查 QQBOT 插件
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Seamless 2-Pane IM Split Body with Draggable Sidebar Handle */}
      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {/* Left Navigation Column: Authorized Group Sessions */}
        <aside
          data-testid="qq-group-sidebar"
          style={{ width: `${sidebarWidth}px` }}
          className="flex shrink-0 flex-col bg-background/25 [[data-pmx-glass='1']_&]:bg-background/12"
        >
          <div className="flex h-12 flex-none items-center gap-1.5 border-b border-border/45 px-3">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
              <Input
                data-pmx-work-panel-control="1"
                value={groupSearchText}
                onChange={(e) => setGroupSearchText(e.target.value)}
                placeholder={`搜索 ${groups.length} 个授权群…`}
                className="h-7.5 rounded-full border-border/50 bg-card/55 pl-8 text-xs"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {filteredGroups.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 px-3 py-10 text-center text-xs text-muted-foreground">
                <UsersIcon className="size-5 opacity-45" />
                <span>
                  {groups.length === 0
                    ? "暂无授权 QQ 群，请先在 QQBOT 插件绑定授权群号。"
                    : "没有匹配的群聊。"}
                </span>
              </div>
            ) : (
              filteredGroups.map((grp) => {
                const isSelected = grp.groupId === selectedGroupId;
                const displayName = grp.groupName ? grp.groupName : `群 ${grp.groupId}`;
                const cleanPreview = grp.lastPreview
                  ? formatQqPlainPreview(grp.lastPreview, { botQqId, botName: botDisplayName })
                  : "";
                return (
                  <button
                    key={grp.groupId}
                    type="button"
                    data-testid={`qq-group-feed-item-${grp.groupId}`}
                    title={`${displayName} (${grp.groupId}) · ${grp.messageCount} 消息 · ${grp.repliedCount} 回复`}
                    onClick={() => setSelectedGroupId(grp.groupId)}
                    className={cn(
                      "group relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "bg-primary/12 text-foreground ring-1 ring-primary/25 shadow-2xs"
                        : "bg-transparent text-muted-foreground hover:bg-card/55 hover:text-foreground",
                    )}
                  >
                    <div className="relative shrink-0">
                      <QqEntityAvatar
                        type="group"
                        id={grp.groupId}
                        name={displayName}
                        size={40}
                        shape="rounded"
                      />
                      {grp.authorized ? (
                        <span
                          aria-hidden="true"
                          className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-background bg-emerald-400"
                        />
                      ) : null}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13px] font-semibold text-foreground">
                          {displayName}
                        </span>
                        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground/80 tabular-nums">
                          {formatShortTime(grp.lastMessageAt)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[11.5px] text-muted-foreground">
                          {cleanPreview
                            ? `${grp.lastSenderName ? `${grp.lastSenderName}: ` : ""}${cleanPreview}`
                            : "等待群消息流入…"}
                        </span>
                        {grp.messageCount > 0 ? (
                          <span
                            className={cn(
                              "inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[10px] font-medium tabular-nums",
                              isSelected
                                ? "bg-primary/18 text-primary"
                                : "bg-muted/80 text-muted-foreground",
                            )}
                          >
                            {grp.messageCount}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Interactive Drag Handle: Left Group List ↔ Chat Stage */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整群列表宽度（双击还原默认）"
          data-testid="qq-group-sidebar-resize-handle"
          title="左右拖动调整群列表宽度 · 双击还原默认"
          onPointerDown={handleSidebarResizeStart}
          onDoubleClick={() => {
            setSidebarWidth(defaultSidebarWidth);
            writeStoredNumber(STORAGE_SIDEBAR_WIDTH_KEY, null);
          }}
          className="group relative flex w-2 shrink-0 cursor-col-resize items-center justify-center select-none"
        >
          <span
            className={cn(
              "h-full w-px transition-all duration-150",
              resizingTarget === "sidebar"
                ? "w-[2px] bg-primary/80"
                : "bg-border/55 group-hover:w-[2px] group-hover:bg-primary/60",
            )}
          />
        </div>

        {/* Right Main IM Stage: Compact Single-Row Sub-Header + Adaptive/Resizable Timeline + Floating Composer */}
        <section
          ref={chatStageRef}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {/* Active Group Single-Row Header */}
          <div className="flex h-12 flex-none items-center justify-between gap-2 border-b border-border/45 px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              {activeGroup ? (
                <>
                  <QqEntityAvatar
                    type="group"
                    id={activeGroup.groupId}
                    name={activeGroup.groupName || activeGroup.groupId}
                    size={30}
                    shape="rounded"
                  />
                  <div className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate text-[13.5px] font-semibold text-foreground">
                      {activeGroup.groupName || `群 ${activeGroup.groupId}`}
                    </span>
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="hidden shrink-0 cursor-default font-mono text-[11px] text-muted-foreground/80 sm:inline" />
                        }
                      >
                        {activeGroup.groupId}
                      </TooltipTrigger>
                      <TooltipPopup side="bottom" sideOffset={6} className="font-mono text-xs">
                        记忆隔离空间：social/qq-group-{activeGroup.groupId}
                      </TooltipPopup>
                    </Tooltip>
                  </div>
                </>
              ) : (
                <span className="text-xs text-muted-foreground">请选择左侧授权群</span>
              )}
              {!standalone ? compliancePill : null}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <ContinuityPillGroup
                ariaLabel="群聊消息筛选"
                size="sm"
                value={filter}
                onChange={(next) => setFilter(next)}
                options={[
                  { id: "all", label: "全部" },
                  { id: "replies", label: "互动" },
                  { id: "skipped", label: "拦截" },
                ]}
              />

              <div className="relative hidden w-36 xl:block">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3 -translate-y-1/2 text-muted-foreground/75" />
                <Input
                  data-pmx-work-panel-control="1"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="搜发言 / QQ…"
                  className="h-7 rounded-full border-border/50 bg-card/55 pl-7 text-[11px]"
                />
              </div>

              {!standalone ? (
                <>
                  {liveSyncButton}
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={loadingGroups || loadingMessages}
                    aria-label="立即刷新群聊实况"
                    title="立即刷新"
                    onClick={() => {
                      void loadGroups(false);
                      if (selectedGroupId) void loadMessages(selectedGroupId, filter, false);
                    }}
                  >
                    <RefreshCwIcon
                      className={cn(
                        "size-3.5",
                        (loadingGroups || loadingMessages) && "animate-spin",
                      )}
                    />
                  </Button>
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost-muted"
                          aria-label="在全屏工作台打开群聊实况"
                          onClick={openStandaloneMonitor}
                        />
                      }
                    >
                      <Maximize2Icon className="size-3.5" />
                    </TooltipTrigger>
                    <TooltipPopup side="bottom" sideOffset={6}>
                      全屏打开群聊实况监视台
                    </TooltipPopup>
                  </Tooltip>
                </>
              ) : null}

              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={!selectedGroupId || clearing || messages.length === 0}
                      aria-label="清空当前群本地实况视图"
                      onClick={() => void handleClearCurrentGroup()}
                    />
                  }
                >
                  <Trash2Icon className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="bottom" sideOffset={6}>
                  清空当前群本地实况视图（不影响群记忆）
                </TooltipPopup>
              </Tooltip>
            </div>
          </div>

          {/* Adaptive Full-Width / User-Resizable Timeline Body */}
          <div
            ref={feedScrollRef}
            data-testid="qq-group-feed-timeline"
            className="relative min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-7"
          >
            {!selectedGroupId ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
                <MessageSquareIcon className="size-6 opacity-35" />
                <span>请先在左侧选择一个授权 QQ 群查看实况。</span>
              </div>
            ) : loadingMessages && visibleMessages.length === 0 ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin text-primary" />
                正在加载群聊实况…
              </div>
            ) : visibleMessages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                <span className="inline-flex size-10 items-center justify-center rounded-2xl border border-border/50 bg-card/70">
                  <MessageSquareIcon className="size-4 text-primary/80" />
                </span>
                <span className="font-medium text-foreground">当前筛选条件下暂无群聊消息</span>
                <span className="max-w-sm text-[11.5px] text-muted-foreground">
                  群里有新消息流入时，这里会自动呈现真实头像、富媒体消息与机器人回复。
                </span>
              </div>
            ) : (
              <div
                data-testid="qq-group-feed-column"
                style={contentColumnStyle}
                className="relative mx-auto flex w-full flex-col gap-2.5"
              >
                {/* Symmetric Edge Drag Rails for Adjusting Chat Reading Width */}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖动调整聊天区宽度（双击还原自适应）"
                  data-testid="qq-group-content-resize-left"
                  title="左右拖动调整聊天区阅读宽度 · 双击还原自适应满宽"
                  onPointerDown={handleContentResizeStart("left")}
                  onDoubleClick={resetContentWidth}
                  className="group absolute top-0 bottom-0 -left-3 hidden w-2.5 cursor-ew-resize items-center justify-center md:flex"
                >
                  <span
                    className={cn(
                      "h-24 w-1 rounded-full transition-all duration-150",
                      resizingTarget === "content"
                        ? "bg-primary/70 opacity-100"
                        : "bg-primary/45 opacity-0 group-hover:opacity-100",
                    )}
                  />
                </div>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖动调整聊天区宽度（双击还原自适应）"
                  data-testid="qq-group-content-resize-right"
                  title="左右拖动调整聊天区阅读宽度 · 双击还原自适应满宽"
                  onPointerDown={handleContentResizeStart("right")}
                  onDoubleClick={resetContentWidth}
                  className="group absolute top-0 -right-3 bottom-0 hidden w-2.5 cursor-ew-resize items-center justify-center md:flex"
                >
                  <span
                    className={cn(
                      "h-24 w-1 rounded-full transition-all duration-150",
                      resizingTarget === "content"
                        ? "bg-primary/70 opacity-100"
                        : "bg-primary/45 opacity-0 group-hover:opacity-100",
                    )}
                  />
                </div>

                {visibleMessages.map((entry, idx) => {
                  const prev = idx > 0 ? visibleMessages[idx - 1] : null;
                  const showTimeDivider = !prev || entry.timestamp - prev.timestamp > 5 * 60_000;
                  const isOutbound = entry.direction === "outbound";
                  const compactSameSender =
                    !showTimeDivider &&
                    prev !== null &&
                    prev.direction === entry.direction &&
                    prev.senderId === entry.senderId &&
                    (isOutbound ? prev.origin === entry.origin : prev.outcome === entry.outcome) &&
                    entry.timestamp - prev.timestamp < 90_000;

                  const outcomeBadge = !isOutbound
                    ? resolveHighSignalOutcomeBadge(entry.outcome, entry.triggerReason)
                    : null;
                  const originTag = isOutbound ? resolveOriginTag(entry.origin) : null;
                  const extraMediaTags = filterRedundantMediaTags(entry.text, entry.mediaTags);

                  return (
                    <div key={entry.id} className="flex flex-col gap-2">
                      {showTimeDivider ? (
                        <div className="my-1.5 flex justify-center">
                          <span className="rounded-full bg-muted/55 px-2.5 py-0.5 font-mono text-[10.5px] text-muted-foreground/85 tabular-nums backdrop-blur-xs">
                            {formatDividerLabel(entry.timestamp)}
                          </span>
                        </div>
                      ) : null}

                      {isOutbound ? (
                        <div
                          data-testid="qq-group-feed-msg-outbound"
                          className={cn(
                            "flex items-start justify-end gap-2.5",
                            compactSameSender && "-mt-1.5",
                          )}
                        >
                          <div className="flex max-w-[min(78%,720px)] flex-col items-end gap-1">
                            {!compactSameSender ? (
                              <div className="flex flex-wrap items-center justify-end gap-1.5 px-0.5 text-[11.5px] text-muted-foreground">
                                {originTag ? (
                                  <span
                                    className={cn(
                                      "inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium",
                                      originTag.tone === "warning"
                                        ? "bg-amber-500/14 text-amber-700 dark:text-amber-300"
                                        : originTag.tone === "info"
                                          ? "bg-sky-500/14 text-sky-700 dark:text-sky-300"
                                          : "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300",
                                    )}
                                  >
                                    {originTag.label}
                                  </span>
                                ) : null}
                                <span className="font-medium text-foreground/90">
                                  {entry.senderName}
                                </span>
                                <span
                                  title={formatFullTimestamp(entry.timestamp)}
                                  className="font-mono text-[10.5px] text-muted-foreground/75 tabular-nums"
                                >
                                  {formatDetailedTime(entry.timestamp)}
                                </span>
                              </div>
                            ) : null}

                            <div
                              data-pmx-work-panel-card="1"
                              className={cn(
                                "rounded-2xl border px-3.5 py-2.5 text-[13.5px] leading-[1.6] whitespace-pre-wrap break-words text-foreground shadow-2xs",
                                compactSameSender ? "rounded-tr-md" : "rounded-tr-sm",
                                entry.origin === "playful_refusal"
                                  ? "border-amber-500/28 bg-gradient-to-br from-amber-500/14 to-amber-500/6"
                                  : "border-primary/28 bg-gradient-to-br from-primary/16 to-primary/8",
                              )}
                            >
                              <RichQqMessageBody
                                text={entry.text}
                                botQqId={botQqId}
                                botName={botDisplayName}
                                isOutbound
                              />
                            </div>

                            {extraMediaTags.length > 0 ? (
                              <div className="flex flex-wrap justify-end gap-1">
                                {extraMediaTags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="rounded-md bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>

                          <div className="mt-0.5 w-8 shrink-0">
                            {!compactSameSender ? (
                              <ChiefSecretaryAvatar
                                size={32}
                                alt={entry.senderName}
                                avatarRevision={chiefAvatar.revision}
                              />
                            ) : null}
                          </div>
                        </div>
                      ) : (
                        <div
                          data-testid="qq-group-feed-msg-inbound"
                          className={cn("flex items-start gap-2.5", compactSameSender && "-mt-1.5")}
                        >
                          <div className="mt-0.5 w-8 shrink-0">
                            {!compactSameSender ? (
                              <QqEntityAvatar
                                type="user"
                                id={entry.senderId}
                                name={entry.senderName}
                                size={32}
                                shape="circle"
                                isOwner={entry.isOwner}
                              />
                            ) : null}
                          </div>

                          <div className="flex max-w-[min(78%,720px)] flex-col items-start gap-1">
                            {!compactSameSender ? (
                              <div className="flex flex-wrap items-center gap-1.5 px-0.5 text-[11.5px] text-muted-foreground">
                                <span
                                  title={`QQ: ${entry.senderId}`}
                                  className="font-medium text-foreground/90"
                                >
                                  {entry.senderName}
                                </span>
                                {entry.isOwner ? (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/14 px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                    <CheckCircle2Icon className="size-2.5" />
                                    主人
                                  </span>
                                ) : entry.senderRole === "owner" ? (
                                  <Badge size="sm" variant="outline">
                                    群主
                                  </Badge>
                                ) : entry.senderRole === "admin" ? (
                                  <Badge size="sm" variant="outline">
                                    管理
                                  </Badge>
                                ) : null}
                                {outcomeBadge ? (
                                  <Tooltip>
                                    <TooltipTrigger
                                      render={
                                        <span
                                          className={cn(
                                            "inline-flex cursor-default items-center rounded-full px-2 py-0.5 text-[10px] font-medium",
                                            outcomeBadge.tone === "success"
                                              ? "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300"
                                              : outcomeBadge.tone === "warning"
                                                ? "bg-amber-500/14 text-amber-700 dark:text-amber-300"
                                                : outcomeBadge.tone === "destructive"
                                                  ? "bg-destructive/15 text-destructive"
                                                  : outcomeBadge.tone === "info"
                                                    ? "bg-sky-500/14 text-sky-700 dark:text-sky-300"
                                                    : "bg-muted/70 text-muted-foreground",
                                          )}
                                        />
                                      }
                                    >
                                      {outcomeBadge.label}
                                    </TooltipTrigger>
                                    {entry.detail ? (
                                      <TooltipPopup
                                        side="top"
                                        sideOffset={6}
                                        className="max-w-xs text-xs"
                                      >
                                        {entry.detail}
                                      </TooltipPopup>
                                    ) : null}
                                  </Tooltip>
                                ) : null}
                                <span
                                  title={formatFullTimestamp(entry.timestamp)}
                                  className="font-mono text-[10.5px] text-muted-foreground/75 tabular-nums"
                                >
                                  {formatDetailedTime(entry.timestamp)}
                                </span>
                              </div>
                            ) : null}

                            <div
                              data-pmx-work-panel-card="1"
                              className={cn(
                                "rounded-2xl border px-3.5 py-2.5 text-[13.5px] leading-[1.6] whitespace-pre-wrap break-words text-foreground shadow-2xs",
                                compactSameSender ? "rounded-tl-md" : "rounded-tl-sm",
                                entry.isOwner
                                  ? "border-emerald-500/26 bg-emerald-500/10"
                                  : "border-border/40 bg-card/88 dark:bg-card/72 [[data-pmx-glass='1']_&]:bg-card/62",
                              )}
                            >
                              <RichQqMessageBody
                                text={entry.text}
                                botQqId={botQqId}
                                botName={botDisplayName}
                                isOutbound={false}
                              />
                            </div>

                            {extraMediaTags.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {extraMediaTags.map((tag) => (
                                  <span
                                    key={tag}
                                    className="rounded-md bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground"
                                  >
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            ) : null}

                            {entry.outcome === "error" && entry.detail ? (
                              <div className="mt-0.5 flex flex-wrap items-center gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3 py-1.5 text-[11.5px] text-destructive">
                                <AlertTriangleIcon className="size-3.5 shrink-0" />
                                <span className="min-w-0 flex-1 break-all">{entry.detail}</span>
                                {entry.detail.includes("AGY_MULTI_USER_FORBIDDEN") ||
                                entry.detail.includes("EXTERNAL_SUBSCRIPTION") ? (
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={openChiefMemorySettings}
                                  >
                                    查看合规设置
                                  </Button>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Floating Composer-Style Owner Manual Send Bar (Aligned 1:1 with Content Column Width) */}
          <div className="flex-none border-t border-border/45 px-4 py-3 md:px-7">
            <div
              data-pmx-work-panel-control="1"
              style={contentColumnStyle}
              className="mx-auto flex w-full items-center gap-2.5 rounded-2xl border border-border/60 bg-card/82 px-3 py-1.5 shadow-xs transition-all duration-150 focus-within:border-primary/45 focus-within:ring-2 focus-within:ring-primary/15 [[data-pmx-glass='1']_&]:bg-card/65"
            >
              <ChiefSecretaryAvatar
                size={24}
                alt={botDisplayName}
                avatarRevision={chiefAvatar.revision}
              />
              <Input
                data-testid="qq-group-feed-manual-input"
                value={draftMessage}
                disabled={!selectedGroupId || sending}
                onChange={(e) => setDraftMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleManualSend();
                  }
                }}
                placeholder={
                  selectedGroupId
                    ? `以 ${botDisplayName} 身份向 ${activeGroup?.groupName || `群 ${selectedGroupId}`} 发消息（Enter 发送）…`
                    : "请先在左侧选择授权群"
                }
                className="h-9 flex-1 border-0 bg-transparent px-1 text-[13px] shadow-none focus-visible:ring-0"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!selectedGroupId || !draftMessage.trim() || sending}
                onClick={() => void handleManualSend()}
                className={cn(
                  "h-8 shrink-0 gap-1.5 rounded-xl px-3.5 text-xs font-medium transition-all",
                  draftMessage.trim() &&
                    "bg-primary/18 text-primary hover:bg-primary/26 border border-primary/30",
                )}
              >
                {sending ? (
                  <Loader2Icon className="size-3.5 animate-spin" />
                ) : (
                  <SendIcon className="size-3.5" />
                )}
                发送
              </Button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );

  if (!standalone) {
    return monitorSurface;
  }

  return (
    <SidebarInset className="h-dvh min-w-0 flex-1 overflow-hidden">
      <PrismuxStageFrame
        glassZone="workPanels"
        rightPanelOpen={topbarPortal.standaloneRightPanelOpen}
      >
        {monitorSurface}
      </PrismuxStageFrame>
    </SidebarInset>
  );
});
