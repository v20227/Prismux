import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";

import { cn } from "../../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../../components/ui/tooltip";
import { useOptionalPrismuxRuntime } from "../../PrismuxRuntimeProvider";
import { useChiefAvatarSrc } from "../../ChiefSecretaryAvatar";
import { PluginIconBadge } from "./PluginIconBadge";

export const PRISMUX_PLUGINS_CHANGED_EVENT = "prismux:plugins-changed";

export function dispatchPrismuxPluginsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(PRISMUX_PLUGINS_CHANGED_EVENT));
  }
}

export interface SidebarFooterPluginEntry {
  readonly pluginId: string;
  readonly version: string;
  readonly title: string;
  readonly subtitle: string;
  readonly icon: "plugin-icon" | "prismux-app" | "puzzle";
  readonly iconUrl?: string;
  readonly routePath: string;
  readonly statusRoute?: string;
}

interface InstalledPluginApiItem {
  readonly enabled?: boolean;
  readonly mounted?: boolean;
  readonly iconUrl?: string;
  readonly manifest?: {
    readonly id?: string;
    readonly version?: string;
    readonly icon?: string;
    readonly settingsEntry?: {
      readonly slot?: string;
      readonly title?: string;
      readonly subtitle?: string;
      readonly icon?: "plugin-icon" | "prismux-app" | "puzzle";
      readonly routeSlug?: string;
      readonly statusRoute?: string;
    };
  };
}

interface PluginLiveSummary {
  readonly tone: "online" | "waiting" | "idle" | "error";
  readonly label: string;
}

export function extractSidebarFooterEntries(rawResponse: unknown): SidebarFooterPluginEntry[] {
  if (typeof rawResponse !== "object" || rawResponse === null) return [];
  const rec = rawResponse as { plugins?: unknown };
  if (!Array.isArray(rec.plugins)) return [];

  const entries: SidebarFooterPluginEntry[] = [];
  for (const item of rec.plugins as InstalledPluginApiItem[]) {
    if (!item || item.enabled !== true || item.mounted !== true) continue;
    const manifest = item.manifest;
    const entry = manifest?.settingsEntry;
    if (
      !manifest?.id ||
      !entry ||
      entry.slot !== "settings-sidebar-footer" ||
      typeof entry.title !== "string" ||
      !entry.title.trim() ||
      typeof entry.routeSlug !== "string" ||
      !entry.routeSlug.trim()
    ) {
      continue;
    }
    entries.push({
      pluginId: manifest.id,
      version: typeof manifest.version === "string" ? manifest.version : "",
      title: entry.title.trim(),
      subtitle:
        typeof entry.subtitle === "string" && entry.subtitle.trim().length > 0
          ? entry.subtitle.trim()
          : "插件控制台",
      icon:
        entry.icon === "plugin-icon"
          ? "plugin-icon"
          : entry.icon === "prismux-app"
            ? "prismux-app"
            : "puzzle",
      ...(typeof item.iconUrl === "string" && item.iconUrl.trim().length > 0
        ? { iconUrl: item.iconUrl.trim() }
        : {}),
      routePath: `/settings/plugin/${entry.routeSlug.trim()}`,
      ...(typeof entry.statusRoute === "string" && entry.statusRoute.startsWith("/")
        ? { statusRoute: entry.statusRoute }
        : {}),
    });
  }
  return entries;
}

function summarizePluginStatus(raw: unknown, fallbackSubtitle: string): PluginLiveSummary {
  if (typeof raw !== "object" || raw === null) {
    return { tone: "idle", label: fallbackSubtitle };
  }
  const rec = raw as {
    wsConnected?: boolean;
    runtime?: {
      phase?: string;
      activeMode?: string;
      botUin?: string | null;
    };
  };
  const modeLabel =
    rec.runtime?.activeMode === "win-isolated"
      ? "独立隔离"
      : rec.runtime?.activeMode === "wsl-linux"
        ? "WSL2"
        : rec.runtime?.activeMode === "linux-native"
          ? "Linux 托管"
          : rec.runtime?.activeMode === "external-onebot"
            ? "外部 OneBot"
            : "本机 QQ";
  const phase = rec.runtime?.phase;
  if (phase === "ready" || rec.wsConnected === true) {
    return {
      tone: "online",
      label: rec.runtime?.botUin ? `${modeLabel} · ${rec.runtime.botUin}` : `${modeLabel} · 在线`,
    };
  }
  if (phase === "waiting_login" || phase === "starting" || phase === "installing") {
    return {
      tone: "waiting",
      label: phase === "installing" ? "部署运行时中…" : `${modeLabel} · 待扫码`,
    };
  }
  if (phase === "error") {
    return { tone: "error", label: `${modeLabel} · 异常` };
  }
  return { tone: "idle", label: `${modeLabel} · 未启动` };
}

export function SettingsPluginSidebarFooter({
  pathname,
  compactRail,
  entriesOverride,
}: {
  readonly pathname: string;
  readonly compactRail: boolean;
  /** Optional test hook to inject entries directly without live daemon fetch. */
  readonly entriesOverride?: readonly SidebarFooterPluginEntry[];
}) {
  const navigate = useNavigate();
  const runtime = useOptionalPrismuxRuntime();
  const daemon = runtime?.daemon;
  const [entries, setEntries] = useState<readonly SidebarFooterPluginEntry[]>(
    entriesOverride ?? [],
  );
  const [summaries, setSummaries] = useState<Readonly<Record<string, PluginLiveSummary>>>({});
  const chiefAvatar = useChiefAvatarSrc();
  const [failedAvatarSrc, setFailedAvatarSrc] = useState<string | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to daemon installed-plugin registry & live plugin-change events
  useEffect(() => {
    if (entriesOverride !== undefined) {
      setEntries(entriesOverride);
      return;
    }
    if (!daemon) {
      setEntries([]);
      return;
    }
    let disposed = false;
    const load = async () => {
      try {
        const res = await daemon.requestJson<unknown>("/v1/plugins/installed");
        if (disposed) return;
        const next = extractSidebarFooterEntries(res);
        setEntries(next);
        // Probe live status for each mounted footer plugin
        for (const item of next) {
          if (!item.statusRoute) continue;
          try {
            const status = await daemon.requestJson<unknown>(item.statusRoute);
            if (disposed) return;
            setSummaries((prev) => ({
              ...prev,
              [item.pluginId]: summarizePluginStatus(status, item.subtitle),
            }));
          } catch {
            // Keep fallback subtitle if status probe is momentarily unavailable
          }
        }
      } catch {
        if (!disposed) setEntries([]);
      }
    };
    void load();
    const onChanged = () => {
      void load();
    };
    window.addEventListener(PRISMUX_PLUGINS_CHANGED_EVENT, onChanged);
    const timer = window.setInterval(() => {
      void load();
    }, 10_000);
    return () => {
      disposed = true;
      window.removeEventListener(PRISMUX_PLUGINS_CHANGED_EVENT, onChanged);
      window.clearInterval(timer);
    };
  }, [daemon, entriesOverride]);

  if (entries.length === 0) {
    return null;
  }

  const hasCustomChiefAvatar = chiefAvatar.isCustom && failedAvatarSrc !== chiefAvatar.src;
  return (
    <div
      data-settings-plugin-footer="true"
      className={cn("relative shrink-0", compactRail ? "p-1.5" : "pt-1")}
    >
      {/* Decorative soft gradient top edge instead of a harsh horizontal divider */}
      <div
        aria-hidden="true"
        data-plugin-footer-top-rim="true"
        className="pointer-events-none mx-3 h-px"
        style={{
          background:
            "linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--pmx-accent, var(--primary)) 42%, var(--sidebar-border)) 50%, transparent 100%)",
        }}
      />
      <div className="flex flex-col">
        {entries.map((entry) => {
          const isActive =
            pathname === entry.routePath || pathname.startsWith(`${entry.routePath}/`);
          const summary = summaries[entry.pluginId] ?? {
            tone: "idle" as const,
            label: entry.subtitle,
          };
          const statusDotClass =
            summary.tone === "online"
              ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.75)]"
              : summary.tone === "waiting"
                ? "bg-amber-400 animate-pulse"
                : summary.tone === "error"
                  ? "bg-destructive"
                  : "bg-muted-foreground/55";

          const dockButton = (
            <button
              key={entry.pluginId}
              type="button"
              data-settings-plugin-entry={entry.pluginId}
              data-active={isActive ? "true" : "false"}
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                void navigate({ to: entry.routePath as never });
              }}
              style={
                isActive
                  ? {
                      background:
                        "linear-gradient(180deg, color-mix(in srgb, var(--pmx-accent, var(--primary)) 16%, transparent) 0%, color-mix(in srgb, var(--pmx-accent, var(--primary)) 7%, transparent) 100%)",
                      boxShadow:
                        "inset 0 1px 0 color-mix(in srgb, var(--pmx-accent, var(--primary)) 35%, transparent)",
                    }
                  : {
                      background:
                        "linear-gradient(180deg, color-mix(in srgb, var(--sidebar-foreground) 4%, transparent) 0%, transparent 100%)",
                    }
              }
              className={cn(
                "group/plugin-dock relative flex w-full cursor-pointer items-center gap-3 overflow-hidden text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                compactRail
                  ? "justify-center rounded-xl p-2 hover:bg-sidebar-row-hover"
                  : "rounded-b-[inherit] px-4 py-3.5 hover:bg-sidebar-row-hover/85",
              )}
            >
              {isActive && !compactRail ? (
                <span
                  aria-hidden="true"
                  className="absolute inset-y-2.5 start-0 w-[3px] rounded-r-full"
                  style={{ backgroundColor: "var(--pmx-accent, var(--primary))" }}
                />
              ) : null}
              {(() => {
                const useSyncedChiefAvatar =
                  hasCustomChiefAvatar &&
                  (entry.icon === "prismux-app" ||
                    entry.pluginId === "qq" ||
                    entry.pluginId === "prismux-plugin-qq");
                return (
                  <span
                    className={cn(
                      "relative flex size-9 shrink-0 items-center justify-center bg-background/55 ring-1 ring-inset ring-foreground/10",
                      useSyncedChiefAvatar ? "rounded-full" : "rounded-xl",
                    )}
                  >
                    {useSyncedChiefAvatar ? (
                      <img
                        src={chiefAvatar.src}
                        alt={entry.title}
                        data-pmx-qqbot-synced-avatar="true"
                        data-pmx-chief-avatar-custom="1"
                        onError={() => {
                          setFailedAvatarSrc(chiefAvatar.src);
                        }}
                        className="size-7 rounded-full object-cover select-none"
                        draggable={false}
                      />
                    ) : (
                      <PluginIconBadge
                        pluginId={entry.pluginId}
                        alt={entry.title}
                        resolvedDaemonIconUrl={
                          entry.iconUrl && typeof daemon?.resolveMediaUrl === "function"
                            ? daemon.resolveMediaUrl(entry.iconUrl)
                            : null
                        }
                        fallbackKind={entry.icon === "prismux-app" ? "prismux-app" : "puzzle"}
                        className="size-8 rounded-lg border-0 bg-transparent"
                        sizePx={32}
                      />
                    )}
                    <span
                      aria-hidden="true"
                      data-plugin-status-tone={summary.tone}
                      className={cn(
                        "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background",
                        statusDotClass,
                      )}
                    />
                  </span>
                );
              })()}
              {!compactRail ? (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-[13.5px] font-semibold tracking-wide text-sidebar-foreground">
                        {entry.title}
                      </span>
                      <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 font-mono text-[10px] leading-none text-sidebar-muted-foreground">
                        插件
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[11.5px] leading-4 text-sidebar-muted-foreground">
                      {summary.label}
                    </span>
                  </span>
                  <ChevronRightIcon className="size-4 shrink-0 text-sidebar-muted-foreground/65 transition-transform duration-150 group-hover/plugin-dock:translate-x-0.5 group-hover/plugin-dock:text-sidebar-foreground" />
                </>
              ) : null}
            </button>
          );

          if (compactRail) {
            return (
              <Tooltip key={entry.pluginId}>
                <TooltipTrigger render={dockButton} />
                <TooltipPopup side="right">
                  {entry.title} · {summary.label}
                </TooltipPopup>
              </Tooltip>
            );
          }

          return dockButton;
        })}
      </div>
    </div>
  );
}
