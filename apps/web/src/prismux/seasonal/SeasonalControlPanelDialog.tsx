/**
 * Floating non-blocking Seasonal, 24 Solar Terms & Festival Control Panel.
 *
 * Opened from the brand menu item directly below "Toggle Developer Tools" (`切换节气与节日`)
 * or via `Ctrl+Alt+S` (Windows/Linux) / `⌥⌘S` (macOS).
 * Positioned as a sleek top-right floating inspector so the user can watch the composer frost/maple
 * frame, roof prop, companion pet, status bar snowdrift, and welcome slogan update live as they click.
 */

import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  SEASONAL_PREVIEW_PRESETS,
  SOLAR_TERMS,
  type SeasonalAtmosphereConfig,
  type SeasonalAtmosphereIntensity,
  type SeasonalFestivalScope,
  type SeasonalPreviewPresetId,
  type SeasonId,
} from "@prismux/appearance";
import { RotateCcwIcon, SparklesIcon, WindIcon, XIcon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useLocale } from "gt-react";
import { isMacPlatform } from "@prismux/core-shared/keybindings";
import {
  getSeasonalBridgeState,
  getSeasonalPreviewContextPercent,
  setSeasonalPreviewContextPercent,
  subscribeSeasonalBridge,
  subscribeSeasonalControlPanelToggle,
  triggerSeasonalPropInteraction,
} from "./seasonalSceneBridge";

export interface SeasonalControlPanelDialogProps {
  readonly config: SeasonalAtmosphereConfig;
  readonly onChange: (next: SeasonalAtmosphereConfig) => void;
}

const SEASON_GROUPS: readonly {
  readonly id: SeasonId;
  readonly labelZh: string;
  readonly labelEn: string;
  readonly accent: string;
}[] = [
  { id: "spring", labelZh: "春 · 六节气", labelEn: "Spring", accent: "#f472b6" },
  { id: "summer", labelZh: "夏 · 六节气", labelEn: "Summer", accent: "#38bdf8" },
  { id: "autumn", labelZh: "秋 · 六节气", labelEn: "Autumn", accent: "#f97316" },
  { id: "winter", labelZh: "冬 · 六节气", labelEn: "Winter", accent: "#93c5fd" },
];

export function SeasonalControlPanelDialog({ config, onChange }: SeasonalControlPanelDialogProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"presets" | "solar-terms">("presets");
  const [previewContextPct, setPreviewContextPct] = useState<number | null>(() =>
    getSeasonalPreviewContextPercent(),
  );
  const locale = useLocale();
  const isZh = typeof locale === "string" ? locale.toLowerCase().startsWith("zh") : true;
  const platform = typeof navigator !== "undefined" ? navigator.platform : "";
  const shortcutLabel = isMacPlatform(platform) ? "⌥⌘S" : "Ctrl+Alt+S";

  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );

  // Listen to menu / programmatic toggle events
  useEffect(() => {
    return subscribeSeasonalControlPanelToggle((action = "toggle") => {
      setOpen((prev) => {
        if (action === "open") return true;
        if (action === "close") return false;
        return !prev;
      });
    });
  }, []);

  // Global keyboard shortcut: Ctrl+Alt+S (Windows/Linux) / Option+Cmd+S (macOS) + Escape to close
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        return;
      }
      const isMac = isMacPlatform(navigator.platform || "");
      const modPressed = isMac
        ? event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey
        : event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey;
      if (modPressed && (event.code === "KeyS" || event.key.toLowerCase() === "s")) {
        event.preventDefault();
        event.stopPropagation();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  // Restore live thread context when the floating inspector closes
  useEffect(() => {
    if (!open && getSeasonalPreviewContextPercent() !== null) {
      setSeasonalPreviewContextPercent(null);
      setPreviewContextPct(null);
    }
  }, [open]);

  if (!open) return null;

  const normalized = config ?? DEFAULT_SEASONAL_ATMOSPHERE_CONFIG;
  const { snapshot } = bridge;

  const patch = (partial: Partial<SeasonalAtmosphereConfig>) => {
    onChange({ ...normalized, ...partial });
  };

  const selectPreset = (presetId: SeasonalPreviewPresetId | null) => {
    patch({ enabled: true, previewOverride: presetId });
  };

  const seasonPresets = SEASONAL_PREVIEW_PRESETS.filter((item) => item.group === "season");
  const chinesePresets = SEASONAL_PREVIEW_PRESETS.filter((item) => item.group === "chinese");
  const westernPresets = SEASONAL_PREVIEW_PRESETS.filter((item) => item.group === "western");

  const effectiveContextPct = Math.round(
    previewContextPct ?? bridge.contextBuildup.contextPercent ?? bridge.contextBuildup.ratio * 100,
  );

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label={isZh ? "切换节气与节日" : "Seasonal & Festivals"}
      data-pmx-seasonal-control-panel="1"
      data-pmx-glass-zone="overlays"
      className="fixed top-14 right-5 z-[75] flex max-h-[calc(100vh-5.5rem)] w-[min(432px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-border/80 bg-popover/96 text-popover-foreground shadow-2xl backdrop-blur-xl [[data-pmx-glass='1']_&]:border-white/18"
    >
      {/* Top header */}
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg"
            style={{
              backgroundColor: `${snapshot.accentHex}22`,
              color: snapshot.accentHex,
              border: `1px solid ${snapshot.accentHex}44`,
            }}
          >
            <SparklesIcon className="size-3.5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-foreground">
                {isZh ? "切换节气与节日" : "Seasonal & Festivals"}
              </h2>
              <span className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                {shortcutLabel}
              </span>
            </div>
            <p className="truncate text-[11px] text-muted-foreground">
              {snapshot.isPreview
                ? isZh
                  ? `手动预览中 · ${snapshot.badgeZh}`
                  : `Manual preview · ${snapshot.badgeEn}`
                : isZh
                  ? `时区自动 (${snapshot.timeZone}) · ${snapshot.badgeZh}${snapshot.lunarDate ? ` · 农历${snapshot.lunarDate.labelZh}` : ""}`
                  : `Auto (${snapshot.timeZone}) · ${snapshot.badgeEn}`}
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label={isZh ? "关闭面板" : "Close"}
          onClick={() => setOpen(false)}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <XIcon className="size-4" aria-hidden="true" />
        </button>
      </div>

      {/* Master controls & live reset */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-pmx-seasonal-panel-toggle="1"
            onClick={() => patch({ enabled: !normalized.enabled })}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium transition-colors"
            style={
              normalized.enabled
                ? {
                    borderColor: `${snapshot.accentHex}66`,
                    backgroundColor: `${snapshot.accentHex}1e`,
                    color: "var(--foreground)",
                  }
                : {
                    borderColor: "var(--border)",
                    backgroundColor: "transparent",
                    color: "var(--muted-foreground)",
                  }
            }
          >
            <span
              className="size-2 rounded-full"
              style={{
                backgroundColor: normalized.enabled
                  ? snapshot.accentHex
                  : "var(--muted-foreground)",
              }}
            />
            <span>
              {normalized.enabled
                ? isZh
                  ? "氛围已开启"
                  : "Enabled"
                : isZh
                  ? "氛围已关闭"
                  : "Disabled"}
            </span>
          </button>

          <button
            type="button"
            data-pmx-seasonal-panel-auto="1"
            disabled={normalized.previewOverride === null}
            onClick={() => selectPreset(null)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/70 px-2.5 py-1 text-foreground/85 transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RotateCcwIcon className="size-3" aria-hidden="true" />
            <span>{isZh ? "恢复时区自动" : "Restore Auto"}</span>
          </button>
        </div>

        {/* Sub-tabs: Seasons & Festivals vs 24 Solar Terms */}
        <div className="inline-flex rounded-lg border border-border/65 bg-background/70 p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setTab("presets")}
            className={`cursor-pointer rounded-md px-2 py-0.5 font-medium transition-colors ${
              tab === "presets"
                ? "bg-primary/15 text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {isZh ? "四季与节日" : "Seasons & Festivals"}
          </button>
          <button
            type="button"
            onClick={() => setTab("solar-terms")}
            className={`cursor-pointer rounded-md px-2 py-0.5 font-medium transition-colors ${
              tab === "solar-terms"
                ? "bg-primary/15 text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {isZh ? "二十四节气" : "24 Solar Terms"}
          </button>
        </div>
      </div>

      {/* Scrollable selector area */}
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3 text-xs">
        {tab === "presets" ? (
          <>
            {/* 4 Seasons */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                {isZh ? "四季常态" : "Four Seasons"}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {seasonPresets.map((item) => {
                  const active = normalized.previewOverride === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-pmx-seasonal-preset={item.id}
                      onClick={() => selectPreset(item.id)}
                      className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left transition-all hover:bg-accent/60"
                      style={
                        active
                          ? {
                              borderColor: `${item.accentHex}88`,
                              backgroundColor: `${item.accentHex}20`,
                              fontWeight: 600,
                            }
                          : { borderColor: "var(--border)" }
                      }
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.accentHex }}
                      />
                      <span className="truncate">{isZh ? item.labelZh : item.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 7 Chinese Traditional Festivals */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                {isZh ? "中国传统节日（7）" : "Chinese Traditional Festivals (7)"}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {chinesePresets.map((item) => {
                  const active = normalized.previewOverride === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-pmx-seasonal-preset={item.id}
                      onClick={() => selectPreset(item.id)}
                      className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left transition-all hover:bg-accent/60"
                      style={
                        active
                          ? {
                              borderColor: `${item.accentHex}88`,
                              backgroundColor: `${item.accentHex}20`,
                              fontWeight: 600,
                            }
                          : { borderColor: "var(--border)" }
                      }
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.accentHex }}
                      />
                      <span className="truncate">{isZh ? item.labelZh : item.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 5 Western Festivals */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-muted-foreground">
                {isZh ? "西方经典节日（5）" : "Western Festivals (5)"}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {westernPresets.map((item) => {
                  const active = normalized.previewOverride === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-pmx-seasonal-preset={item.id}
                      onClick={() => selectPreset(item.id)}
                      className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left transition-all hover:bg-accent/60"
                      style={
                        active
                          ? {
                              borderColor: `${item.accentHex}88`,
                              backgroundColor: `${item.accentHex}20`,
                              fontWeight: 600,
                            }
                          : { borderColor: "var(--border)" }
                      }
                    >
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: item.accentHex }}
                      />
                      <span className="truncate">{isZh ? item.labelZh : item.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="space-y-3">
            {SEASON_GROUPS.map((group) => {
              const terms = SOLAR_TERMS.filter((term) => term.seasonNorth === group.id);
              return (
                <div key={group.id} className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: group.accent }}
                    />
                    <span>{isZh ? group.labelZh : group.labelEn}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {terms.map((term) => {
                      const presetId: SeasonalPreviewPresetId = `solar-term:${term.id}`;
                      const active = normalized.previewOverride === presetId;
                      return (
                        <button
                          key={term.id}
                          type="button"
                          title={isZh ? term.poeticZh : term.poeticEn}
                          data-pmx-seasonal-preset={presetId}
                          onClick={() => selectPreset(presetId)}
                          className="flex cursor-pointer flex-col items-start rounded-lg border px-2 py-1.5 text-left transition-all hover:bg-accent/60"
                          style={
                            active
                              ? {
                                  borderColor: `${group.accent}88`,
                                  backgroundColor: `${group.accent}20`,
                                }
                              : { borderColor: "var(--border)" }
                          }
                        >
                          <span className="font-medium text-foreground">
                            {isZh ? term.nameZh : term.nameEn}
                          </span>
                          <span className="w-full truncate text-[10px] text-muted-foreground">
                            {isZh ? term.poeticZh : term.poeticEn}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Intensity & Festival Scope compact pills */}
        <div className="grid grid-cols-1 gap-2 rounded-xl border border-border/60 bg-muted/20 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {isZh ? "呈现强度" : "Intensity"}
            </span>
            <div className="inline-flex gap-1">
              {(
                [
                  { id: "full", zh: "完整", en: "Full" },
                  { id: "props-only", zh: "框饰与道具", en: "Props" },
                  { id: "badge-only", zh: "仅微标", en: "Badge" },
                ] as readonly { id: SeasonalAtmosphereIntensity; zh: string; en: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patch({ intensity: opt.id })}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                    normalized.intensity === opt.id
                      ? "border-primary/50 bg-primary/15 font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {isZh ? opt.zh : opt.en}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {isZh ? "节日范围" : "Festivals"}
            </span>
            <div className="inline-flex flex-wrap justify-end gap-1">
              {(
                [
                  { id: "all", zh: "中西全含", en: "All" },
                  { id: "chinese", zh: "中国传统", en: "Chinese" },
                  { id: "western", zh: "西方节日", en: "Western" },
                  { id: "solar-only", zh: "仅节气", en: "Solar" },
                ] as readonly { id: SeasonalFestivalScope; zh: string; en: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => patch({ festivalScope: opt.id })}
                  className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                    normalized.festivalScope === opt.id
                      ? "border-primary/50 bg-primary/15 font-medium text-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  {isZh ? opt.zh : opt.en}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Interactive context buildup & prop preview tester */}
        <div className="space-y-2 rounded-xl border border-border/60 bg-muted/20 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-foreground/90">
              {isZh
                ? `上下文堆料试看：${effectiveContextPct}%`
                : `Context buildup preview: ${effectiveContextPct}%`}
            </span>
            {previewContextPct !== null ? (
              <button
                type="button"
                onClick={() => {
                  setSeasonalPreviewContextPercent(null);
                  setPreviewContextPct(null);
                }}
                className="cursor-pointer text-[11px] text-primary hover:underline"
              >
                {isZh ? "恢复实时上下文" : "Use live context"}
              </button>
            ) : (
              <span className="text-[10px] text-muted-foreground">
                {isZh ? "当前跟随真实会话" : "Synced to thread"}
              </span>
            )}
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={2}
            value={effectiveContextPct}
            aria-label={isZh ? "上下文堆料试看百分比" : "Context buildup preview percent"}
            onChange={(event) => {
              const next = Number(event.target.value);
              setPreviewContextPct(next);
              setSeasonalPreviewContextPercent(next);
            }}
            className="h-1.5 w-full cursor-pointer accent-primary"
          />
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setPreviewContextPct(18);
                setSeasonalPreviewContextPercent(18, { forceCompactionPulse: true });
              }}
              className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border/70 bg-background/60 px-2 py-1 text-[11px] text-foreground/90 transition-colors hover:bg-accent"
            >
              <WindIcon className="size-3" aria-hidden="true" />
              <span>{isZh ? "模拟压缩抖落" : "Simulate Compaction"}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                triggerSeasonalPropInteraction({ actor: "user", action: "panel-test" });
              }}
              className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border/70 bg-background/60 px-2 py-1 text-[11px] text-foreground/90 transition-colors hover:bg-accent"
            >
              <SparklesIcon className="size-3" aria-hidden="true" />
              <span>{isZh ? "触发屋檐互动" : "Trigger Roof Prop"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
