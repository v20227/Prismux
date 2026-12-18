import { useCallback, useMemo, useState, type CSSProperties } from "react";
import type { AppearanceConfig } from "../types.js";
import { resolveSeasonalSnapshot } from "./calendarEngine.js";
import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  SEASONAL_PREVIEW_PRESETS,
  SOLAR_TERMS,
  normalizeSeasonalAtmosphereConfig,
  type SeasonId,
  type SeasonalAtmosphereConfig,
  type SeasonalAtmosphereIntensity,
  type SeasonalFestivalScope,
  type SeasonalPreviewPresetId,
} from "./seasonalCatalog.js";

export interface SeasonalAtmosphereLiveBridge {
  /** Active thread context fill percentage [0..100], or null when unavailable. */
  readonly contextPercent?: number | null;
  /** Temporary slider override percentage [0..100], or null when synced to live thread. */
  readonly previewContextPercent?: number | null;
  readonly onPreviewContextPercentChange?: (percent: number | null) => void;
  readonly onRefreshSlogan?: () => void;
  readonly onSimulateCompaction?: () => void;
  readonly onTriggerRoofProp?: () => void;
}

export interface SeasonalAtmosphereCardProps {
  config: AppearanceConfig;
  onChange: (next: AppearanceConfig) => void;
  /** Optional host bridge enabling live context buildup preview, compaction test & prop trigger. */
  liveBridge?: SeasonalAtmosphereLiveBridge | null;
  /** Compact layout for the narrow right-side Extensions sidebar panel. */
  compact?: boolean;
  className?: string;
}

const INTENSITY_OPTIONS: ReadonlyArray<{
  readonly id: SeasonalAtmosphereIntensity;
  readonly label: string;
  readonly compactLabel: string;
}> = [
  { id: "full", label: "完整氛围与堆积", compactLabel: "完整" },
  { id: "props-only", label: "仅屋檐彩蛋", compactLabel: "框饰与道具" },
  { id: "badge-only", label: "仅节气微标", compactLabel: "仅微标" },
];

const SCOPE_OPTIONS: ReadonlyArray<{
  readonly id: SeasonalFestivalScope;
  readonly label: string;
  readonly hint: string;
}> = [
  { id: "all", label: "中西全含", hint: "中国传统 + 西方节日 + 新年" },
  { id: "chinese", label: "中国传统", hint: "中国传统 + 新年" },
  { id: "western", label: "西方节日", hint: "西方节日 + 新年" },
  { id: "solar-only", label: "仅节气", hint: "仅二十四节气（不含任何节日）" },
];

const SOLAR_TERM_SEASON_GROUPS: ReadonlyArray<{
  readonly id: SeasonId;
  readonly label: string;
  readonly accent: string;
}> = [
  { id: "spring", label: "春 · 六节气", accent: "#f472b6" },
  { id: "summer", label: "夏 · 六节气", accent: "#38bdf8" },
  { id: "autumn", label: "秋 · 六节气", accent: "#f97316" },
  { id: "winter", label: "冬 · 六节气", accent: "#93c5fd" },
];

function splitPresetLabel(raw: string): {
  readonly title: string;
  readonly motif: string | null;
} {
  const parts = raw.split(/\s*[·•]\s*/);
  if (parts.length >= 2) {
    return {
      title: parts[0]!.trim(),
      motif: parts.slice(1).join(" · ").trim() || null,
    };
  }
  return { title: raw.trim(), motif: null };
}

/**
 * 原生季节（按时区二十四节气）与中西节日彩蛋控制卡：
 * 设置页（宽版）与右侧边栏（compact 版）共享同一套完整交互能力：
 * 氛围开关、恢复时区自动、四季与节日 / 二十四节气切换、右侧独立纵向「新年快乐 / Happy New Year」、
 * 呈现强度、四档节日范围权限、上下文堆料试看与屋檐互动测试。
 */
export function SeasonalAtmosphereCard({
  config,
  onChange,
  liveBridge = null,
  compact = false,
  className,
}: SeasonalAtmosphereCardProps) {
  const [activeTab, setActiveTab] = useState<"presets" | "solar-terms">("presets");

  const seasonal = useMemo(
    () =>
      normalizeSeasonalAtmosphereConfig(
        config.seasonalAtmosphere,
        DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
      ),
    [config.seasonalAtmosphere],
  );

  const snapshot = useMemo(() => resolveSeasonalSnapshot({ config: seasonal }), [seasonal]);

  const patchSeasonal = useCallback(
    (patch: Partial<SeasonalAtmosphereConfig>) => {
      onChange({
        ...config,
        seasonalAtmosphere: normalizeSeasonalAtmosphereConfig(
          { ...seasonal, ...patch },
          DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
        ),
      });
    },
    [config, onChange, seasonal],
  );

  const handleToggleEnabled = useCallback(() => {
    patchSeasonal({ enabled: !seasonal.enabled });
  }, [patchSeasonal, seasonal.enabled]);

  const handlePreviewSelect = useCallback(
    (preset: SeasonalPreviewPresetId | null) => {
      const activeFestivalPresetId = snapshot.festival ? `festival:${snapshot.festival.id}` : null;
      const activeSolarTermPresetId =
        snapshot.isSolarTermDay && !snapshot.festival
          ? `solar-term:${snapshot.solarTerm.id}`
          : null;
      const shouldCycleGreeting =
        preset !== null &&
        (seasonal.previewOverride === preset ||
          (activeFestivalPresetId !== null && preset === activeFestivalPresetId) ||
          (activeSolarTermPresetId !== null && preset === activeSolarTermPresetId));

      patchSeasonal({
        enabled: true,
        previewOverride: preset,
      });
      if (shouldCycleGreeting) {
        liveBridge?.onRefreshSlogan?.();
      }
    },
    [liveBridge, patchSeasonal, seasonal.previewOverride, snapshot],
  );

  const seasonPresets = useMemo(
    () => SEASONAL_PREVIEW_PRESETS.filter((p) => p.group === "season"),
    [],
  );
  const chinesePresets = useMemo(
    () => SEASONAL_PREVIEW_PRESETS.filter((p) => p.group === "chinese"),
    [],
  );
  const westernPresets = useMemo(
    () => SEASONAL_PREVIEW_PRESETS.filter((p) => p.group === "western"),
    [],
  );
  const newYearPreset = useMemo(
    () => SEASONAL_PREVIEW_PRESETS.find((p) => p.id === "festival:new-year") ?? null,
    [],
  );

  const isAutoDate = seasonal.previewOverride === null;
  const accentHex = snapshot.accentHex || "#60a5fa";
  const effectiveContextPct = Math.max(
    0,
    Math.min(100, Math.round(liveBridge?.previewContextPercent ?? liveBridge?.contextPercent ?? 0)),
  );
  const hasPreviewContextOverride =
    liveBridge?.previewContextPercent !== null && liveBridge?.previewContextPercent !== undefined;
  const activeScopeMeta =
    SCOPE_OPTIONS.find((item) => item.id === seasonal.festivalScope) ?? SCOPE_OPTIONS[0]!;

  const rootClassName = [
    compact ? "pmx-inline-section" : "pmx-appearance ilook-sec-card",
    "pmx-seasonal-card",
    compact ? "is-compact" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      className={rootClassName}
      data-pmx-seasonal-section="1"
      data-pmx-seasonal-surface={compact ? "sidebar" : "settings"}
    >
      {/* Top header */}
      <div className="pmx-seasonal-header">
        <div className="pmx-seasonal-header-copy">
          <span className={compact ? "pmx-inline-section__title" : "ilook-box-title"}>
            {compact ? "季节与节日彩蛋" : "季节与节日彩蛋 · 二十四节气与屋檐堆料"}
          </span>
          <span className={compact ? "pmx-seasonal-meta-note" : "ilook-box-note"}>
            {snapshot.isPreview
              ? `手动预览中 · ${snapshot.badgeZh}`
              : `时区自动 (${snapshot.timeZone} · ${snapshot.hemisphere === "south" ? "南半球" : "北半球"}) · ${snapshot.badgeZh}${snapshot.lunarDate ? ` · 农历${snapshot.lunarDate.labelZh}` : ""}`}
          </span>
        </div>
        <span
          className="pmx-seasonal-status-badge"
          data-pmx-seasonal-badge="1"
          style={
            seasonal.enabled
              ? ({ "--pmx-seasonal-badge-accent": accentHex } as CSSProperties)
              : undefined
          }
        >
          <span
            className="pmx-seasonal-status-dot"
            aria-hidden="true"
            style={{ backgroundColor: seasonal.enabled ? accentHex : "var(--g4)" }}
          />
          <span>
            {seasonal.enabled
              ? `${snapshot.badgeZh}${snapshot.isPreview ? " · 预览" : ""}`
              : "已关闭"}
          </span>
        </span>
      </div>

      {/* Toolbar: master toggle + restore auto + presets/24-solar-terms sub-tabs */}
      <div className="pmx-seasonal-toolbar">
        <div className="pmx-seasonal-toolbar-left">
          <button
            type="button"
            role="switch"
            aria-checked={seasonal.enabled}
            aria-label="启用原生节气与节日彩蛋"
            data-pmx-seasonal-toggle="1"
            data-checked={seasonal.enabled ? "1" : "0"}
            className={`pmx-seasonal-pill-toggle${seasonal.enabled ? " is-active" : ""}`}
            style={
              seasonal.enabled ? ({ "--pmx-tile-accent": accentHex } as CSSProperties) : undefined
            }
            onClick={handleToggleEnabled}
          >
            <span
              className="pmx-seasonal-status-dot"
              aria-hidden="true"
              style={{ backgroundColor: seasonal.enabled ? accentHex : "var(--g4)" }}
            />
            <span>{seasonal.enabled ? "氛围已开启" : "氛围已关闭"}</span>
          </button>

          {!isAutoDate ? (
            <button
              type="button"
              className="pmx-seasonal-auto-btn"
              data-pmx-seasonal-preview="auto"
              onClick={() => handlePreviewSelect(null)}
            >
              <span>恢复时区自动</span>
            </button>
          ) : null}
        </div>

        <div
          className="pmx-seasonal-seg pmx-seasonal-subtabs"
          role="tablist"
          aria-label="季节预览分类"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "presets"}
            data-pmx-seasonal-tab="presets"
            className={`pmx-seasonal-seg-btn${activeTab === "presets" ? " is-active" : ""}`}
            onClick={() => setActiveTab("presets")}
          >
            四季与节日
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "solar-terms"}
            data-pmx-seasonal-tab="solar-terms"
            className={`pmx-seasonal-seg-btn${activeTab === "solar-terms" ? " is-active" : ""}`}
            onClick={() => setActiveTab("solar-terms")}
          >
            二十四节气
          </button>
        </div>
      </div>

      {seasonal.enabled ? (
        <>
          {/* Preset / 24 Solar Terms Selector */}
          <div className="pmx-seasonal-preview-surface">
            {activeTab === "presets" ? (
              <>
                {/* Four Seasons */}
                <div className="pmx-seasonal-section">
                  <div className="pmx-seasonal-section-head">
                    <span className="pmx-seasonal-section-title">四季常态</span>
                    <span className="pmx-seasonal-section-count">{seasonPresets.length}</span>
                  </div>
                  <div
                    className="pmx-seasonal-grid pmx-seasonal-grid-4"
                    data-pmx-seasonal-grid="seasons"
                  >
                    {seasonPresets.map((preset) => {
                      const active = seasonal.previewOverride === preset.id;
                      const parsed = splitPresetLabel(preset.labelZh);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-label={preset.labelZh}
                          aria-pressed={active}
                          data-pmx-seasonal-preview={preset.id}
                          className={`pmx-seasonal-tile${active ? " is-active" : ""}`}
                          style={{ "--pmx-tile-accent": preset.accentHex } as CSSProperties}
                          onClick={() => handlePreviewSelect(preset.id)}
                        >
                          <span className="pmx-seasonal-tile-top">
                            <span
                              className="pmx-seasonal-dot"
                              aria-hidden="true"
                              style={{ background: preset.accentHex }}
                            />
                            <span className="pmx-seasonal-tile-title">{parsed.title}</span>
                          </span>
                          {parsed.motif ? (
                            <span className="pmx-seasonal-tile-motif">{parsed.motif}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Split Festival Area: Left = Chinese (7) + Western (4); Right = Standalone Vertical New Year Card */}
                <div className="pmx-seasonal-festivals-split" data-pmx-seasonal-festivals-split="1">
                  <div className="pmx-seasonal-festivals-left">
                    {/* Chinese Traditional Festivals (7) */}
                    <div className="pmx-seasonal-section">
                      <div className="pmx-seasonal-section-head">
                        <span className="pmx-seasonal-section-title">中国传统节日</span>
                        <span className="pmx-seasonal-section-count">
                          {chinesePresets.length} · 重复点击换语录
                        </span>
                      </div>
                      <div
                        className="pmx-seasonal-grid pmx-seasonal-grid-cn"
                        data-pmx-seasonal-grid="chinese"
                      >
                        {chinesePresets.map((preset) => {
                          const active = seasonal.previewOverride === preset.id;
                          const parsed = splitPresetLabel(preset.labelZh);
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              aria-label={preset.labelZh}
                              aria-pressed={active}
                              data-pmx-seasonal-preview={preset.id}
                              className={`pmx-seasonal-tile${active ? " is-active" : ""}`}
                              style={{ "--pmx-tile-accent": preset.accentHex } as CSSProperties}
                              onClick={() => handlePreviewSelect(preset.id)}
                            >
                              <span className="pmx-seasonal-tile-top">
                                <span
                                  className="pmx-seasonal-dot"
                                  aria-hidden="true"
                                  style={{ background: preset.accentHex }}
                                />
                                <span className="pmx-seasonal-tile-title">{parsed.title}</span>
                              </span>
                              {parsed.motif ? (
                                <span className="pmx-seasonal-tile-motif">{parsed.motif}</span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Western Classic Festivals (4) */}
                    <div className="pmx-seasonal-section">
                      <div className="pmx-seasonal-section-head">
                        <span className="pmx-seasonal-section-title">西方经典节日</span>
                        <span className="pmx-seasonal-section-count">{westernPresets.length}</span>
                      </div>
                      <div
                        className="pmx-seasonal-grid pmx-seasonal-grid-west"
                        data-pmx-seasonal-grid="western"
                      >
                        {westernPresets.map((preset) => {
                          const active = seasonal.previewOverride === preset.id;
                          const parsed = splitPresetLabel(preset.labelZh);
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              aria-label={preset.labelZh}
                              aria-pressed={active}
                              data-pmx-seasonal-preview={preset.id}
                              className={`pmx-seasonal-tile${active ? " is-active" : ""}`}
                              style={{ "--pmx-tile-accent": preset.accentHex } as CSSProperties}
                              onClick={() => handlePreviewSelect(preset.id)}
                            >
                              <span className="pmx-seasonal-tile-top">
                                <span
                                  className="pmx-seasonal-dot"
                                  aria-hidden="true"
                                  style={{ background: preset.accentHex }}
                                />
                                <span className="pmx-seasonal-tile-title">{parsed.title}</span>
                              </span>
                              {parsed.motif ? (
                                <span className="pmx-seasonal-tile-motif">{parsed.motif}</span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Standalone Right-Side Vertical Card: 新年快乐 / Happy New Year */}
                  {newYearPreset ? (
                    <div className="pmx-seasonal-festivals-right" data-pmx-seasonal-grid="global">
                      <div className="pmx-seasonal-section-head">
                        <span className="pmx-seasonal-section-title">跨年通用</span>
                        <span className="pmx-seasonal-section-count">01·01</span>
                      </div>
                      <button
                        type="button"
                        aria-label="新年快乐 · Happy New Year"
                        aria-pressed={seasonal.previewOverride === newYearPreset.id}
                        data-pmx-seasonal-preview={newYearPreset.id}
                        data-pmx-seasonal-newyear="1"
                        className={`pmx-seasonal-newyear-card${
                          seasonal.previewOverride === newYearPreset.id ? " is-active" : ""
                        }`}
                        style={{ "--pmx-tile-accent": newYearPreset.accentHex } as CSSProperties}
                        onClick={() => handlePreviewSelect(newYearPreset.id)}
                      >
                        <span className="pmx-seasonal-newyear-kicker">
                          <span
                            className="pmx-seasonal-dot"
                            aria-hidden="true"
                            style={{ background: newYearPreset.accentHex }}
                          />
                          <span>
                            {seasonal.festivalScope === "solar-only" ? "仅节气时关闭" : "默认启用"}
                          </span>
                        </span>
                        <span className="pmx-seasonal-newyear-body">
                          <span className="pmx-seasonal-newyear-zh">新年快乐</span>
                          <span className="pmx-seasonal-newyear-en">Happy New Year</span>
                        </span>
                        <span className="pmx-seasonal-newyear-foot">香槟礼花</span>
                      </button>
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              /* 24 Solar Terms Tab */
              <div className="pmx-seasonal-solar-terms" data-pmx-seasonal-grid="solar-terms">
                {SOLAR_TERM_SEASON_GROUPS.map((group) => {
                  const terms = SOLAR_TERMS.filter((term) => term.seasonNorth === group.id);
                  return (
                    <div key={group.id} className="pmx-seasonal-section">
                      <div className="pmx-seasonal-section-head">
                        <span
                          className="pmx-seasonal-section-title"
                          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                        >
                          <span
                            className="pmx-seasonal-dot"
                            aria-hidden="true"
                            style={{ background: group.accent }}
                          />
                          <span>{group.label}</span>
                        </span>
                      </div>
                      <div className="pmx-seasonal-grid pmx-seasonal-grid-solar">
                        {terms.map((term) => {
                          const presetId: SeasonalPreviewPresetId = `solar-term:${term.id}`;
                          const active = seasonal.previewOverride === presetId;
                          return (
                            <button
                              key={term.id}
                              type="button"
                              title={term.poeticZh}
                              aria-pressed={active}
                              data-pmx-seasonal-preview={presetId}
                              className={`pmx-seasonal-tile${active ? " is-active" : ""}`}
                              style={{ "--pmx-tile-accent": group.accent } as CSSProperties}
                              onClick={() => handlePreviewSelect(presetId)}
                            >
                              <span className="pmx-seasonal-tile-title">{term.nameZh}</span>
                              <span className="pmx-seasonal-tile-motif" style={{ paddingLeft: 0 }}>
                                {term.poeticZh}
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
          </div>

          {/* Intensity & Festival Scope */}
          <div className="pmx-seasonal-controls-surface">
            <div className="pmx-seasonal-control-row">
              <div className="pmx-seasonal-control-label">
                <span className="pmx-seasonal-group-label">呈现强度</span>
                {!compact ? (
                  <span className="pmx-seasonal-group-hint">控制输入框堆料粒子与屋檐互动小景</span>
                ) : null}
              </div>
              <div className="pmx-seasonal-seg" role="radiogroup" aria-label="季节氛围呈现强度">
                {INTENSITY_OPTIONS.map((opt) => {
                  const active = seasonal.intensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-pmx-seasonal-intensity={opt.id}
                      className={`pmx-seasonal-seg-btn${active ? " is-active" : ""}`}
                      onClick={() => patchSeasonal({ intensity: opt.id })}
                    >
                      {compact ? opt.compactLabel : opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pmx-seasonal-control-divider" aria-hidden="true" />

            <div className="pmx-seasonal-control-row">
              <div className="pmx-seasonal-control-label">
                <span className="pmx-seasonal-group-label">节日范围</span>
                <span className="pmx-seasonal-group-hint">{activeScopeMeta.hint}</span>
              </div>
              <div className="pmx-seasonal-seg" role="radiogroup" aria-label="节日范围">
                {SCOPE_OPTIONS.map((opt) => {
                  const active = seasonal.festivalScope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      title={opt.hint}
                      data-pmx-seasonal-scope={opt.id}
                      className={`pmx-seasonal-seg-btn${active ? " is-active" : ""}`}
                      onClick={() => patchSeasonal({ festivalScope: opt.id })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Live Context Buildup Preview & Interactive Action Strip */}
          {liveBridge ? (
            <div className="pmx-seasonal-controls-surface" data-pmx-seasonal-live-tools="1">
              <div className="pmx-seasonal-slider-head">
                <div className="pmx-seasonal-slider-title">
                  <span className="pmx-seasonal-group-label">上下文堆料试看</span>
                  <span
                    className="pmx-seasonal-pct-pill"
                    style={{ "--pmx-tile-accent": accentHex } as CSSProperties}
                  >
                    {effectiveContextPct}%
                  </span>
                </div>
                {hasPreviewContextOverride ? (
                  <button
                    type="button"
                    className="pmx-seasonal-link-btn"
                    onClick={() => liveBridge.onPreviewContextPercentChange?.(null)}
                  >
                    恢复实时上下文
                  </button>
                ) : (
                  <span className="pmx-seasonal-group-hint">当前跟随真实会话</span>
                )}
              </div>

              <div className="pmx-seasonal-slider-wrap">
                <div className="pmx-seasonal-slider-track">
                  <div
                    className="pmx-seasonal-slider-fill"
                    style={{
                      width: `${effectiveContextPct}%`,
                      background: `linear-gradient(90deg, color-mix(in srgb, ${accentHex} 66%, transparent), ${accentHex})`,
                    }}
                  />
                </div>
                <div
                  aria-hidden="true"
                  className="pmx-seasonal-slider-thumb"
                  style={{
                    left: `${effectiveContextPct}%`,
                    backgroundColor: accentHex,
                  }}
                />
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={2}
                  value={effectiveContextPct}
                  aria-label="上下文堆料试看百分比"
                  data-pmx-seasonal-context-slider="1"
                  className="pmx-seasonal-slider-input"
                  onChange={(event) => {
                    liveBridge.onPreviewContextPercentChange?.(Number(event.target.value));
                  }}
                />
              </div>

              <div className="pmx-seasonal-actions-grid">
                <button
                  type="button"
                  className="pmx-seasonal-action-btn"
                  data-pmx-seasonal-refresh-slogan="1"
                  onClick={() => liveBridge.onRefreshSlogan?.()}
                >
                  刷新语录
                </button>
                <button
                  type="button"
                  className="pmx-seasonal-action-btn"
                  data-pmx-seasonal-simulate-compaction="1"
                  onClick={() => liveBridge.onSimulateCompaction?.()}
                >
                  模拟压缩抖落
                </button>
                <button
                  type="button"
                  className="pmx-seasonal-action-btn"
                  data-pmx-seasonal-trigger-prop="1"
                  onClick={() => liveBridge.onTriggerRoofProp?.()}
                >
                  触发屋檐互动
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
