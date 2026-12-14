import { useCallback, useMemo } from "react";
import type { AppearanceConfig } from "../types.js";
import { resolveSeasonalSnapshot } from "./calendarEngine.js";
import {
  DEFAULT_SEASONAL_ATMOSPHERE_CONFIG,
  SEASONAL_PREVIEW_PRESETS,
  normalizeSeasonalAtmosphereConfig,
  type SeasonalAtmosphereConfig,
  type SeasonalAtmosphereIntensity,
  type SeasonalFestivalScope,
  type SeasonalPreviewPresetId,
} from "./seasonalCatalog.js";

export interface SeasonalAtmosphereCardProps {
  config: AppearanceConfig;
  onChange: (next: AppearanceConfig) => void;
  /** Compact layout for the narrow right-side appearance studio drawer. */
  compact?: boolean;
  className?: string;
}

const INTENSITY_OPTIONS: ReadonlyArray<{
  readonly id: SeasonalAtmosphereIntensity;
  readonly label: string;
}> = [
  { id: "full", label: "完整氛围与堆积" },
  { id: "props-only", label: "仅屋檐彩蛋" },
  { id: "badge-only", label: "仅节气微标" },
];

const SCOPE_OPTIONS: ReadonlyArray<{
  readonly id: SeasonalFestivalScope;
  readonly label: string;
}> = [
  { id: "all", label: "中西双开" },
  { id: "chinese", label: "仅中国传统" },
  { id: "western", label: "仅西方节日" },
  { id: "solar-only", label: "仅二十四节气" },
];

/**
 * 原生季节（按时区二十四节气）与中西节日彩蛋控制卡：
 * 无宠物插件时独立完整运行，有灵檐伴宠插件时自动解锁伴宠场景互动。
 */
export function SeasonalAtmosphereCard({
  config,
  onChange,
  compact = false,
  className,
}: SeasonalAtmosphereCardProps) {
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
      patchSeasonal({
        enabled: true,
        previewOverride: preset,
      });
    },
    [patchSeasonal],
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

  if (compact) {
    return (
      <section
        className={["pmx-inline-section", "pmx-seasonal-card", className ?? ""]
          .filter(Boolean)
          .join(" ")}
        data-pmx-seasonal-section="1"
      >
        <div className="pmx-inline-section__head">
          <span className="pmx-inline-section__title">季节与节日彩蛋</span>
          <span className="pmx-inline-section__hint">
            {seasonal.enabled ? snapshot.badgeZh : "已关闭"}
          </span>
        </div>

        <div className="pmx-boot-toggle-row">
          <div className="pmx-boot-toggle-meta">
            <span className="pmx-boot-toggle-lbl">启用原生节气与节日彩蛋</span>
            <span className="pmx-boot-toggle-note">
              平日随上下文占用率自然堆积落叶 /
              积雪（压缩自动重置），节日解锁屋檐精致互动彩蛋；有伴宠插件时自动联动。
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={seasonal.enabled}
            aria-label="启用原生节气与节日彩蛋"
            data-pmx-seasonal-toggle="1"
            data-checked={seasonal.enabled ? "1" : "0"}
            className="pmx-switch"
            onClick={handleToggleEnabled}
          >
            <span className="pmx-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      className={["pmx-appearance", "ilook-sec-card", "pmx-seasonal-card", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      data-pmx-seasonal-section="1"
    >
      <div className="ilook-hero-head">
        <div className="ilook-box-head">
          <span className="ilook-box-title">时区节气、自然堆积与中西节日彩蛋</span>
          <span className="ilook-box-note">
            按所在时区自动感应二十四节气与四季：平日随上下文占用率在底栏与屋檐自然堆积落樱 / 清露 /
            落叶 /
            积雪（压缩时同步抖落重置）；中西传统节日解锁精细互动小景，无伴宠插件也可独立畅玩，安装灵檐伴宠后自动联动互动。
          </span>
        </div>
        <span
          className="ilook-hero-badge"
          data-pmx-seasonal-badge="1"
          style={{
            borderColor: seasonal.enabled ? `${snapshot.accentHex}55` : undefined,
            color: seasonal.enabled ? snapshot.accentHex : undefined,
          }}
        >
          {seasonal.enabled
            ? `${snapshot.badgeZh}${snapshot.isPreview ? " · 预览中" : ""}`
            : "已关闭"}
        </span>
      </div>

      <div className="pmx-boot-toggle-row">
        <div className="pmx-boot-toggle-meta">
          <span className="pmx-boot-toggle-lbl">启用原生季节与节日氛围</span>
          <span className="pmx-boot-toggle-note">
            当前时区：{snapshot.timeZone}（{snapshot.hemisphere === "south" ? "南半球" : "北半球"}）
            {snapshot.lunarDate ? ` · 农历 ${snapshot.lunarDate.labelZh}` : ""} · 节气「
            {snapshot.solarTerm.nameZh}」— {snapshot.greetingZh}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={seasonal.enabled}
          aria-label="启用原生季节与节日氛围"
          data-pmx-seasonal-toggle="1"
          data-checked={seasonal.enabled ? "1" : "0"}
          className="pmx-switch"
          onClick={handleToggleEnabled}
        >
          <span className="pmx-switch-thumb" aria-hidden="true" />
        </button>
      </div>

      {seasonal.enabled ? (
        <>
          <div className="pmx-seasonal-controls-grid">
            <div className="pmx-seasonal-control-group">
              <span className="pmx-seasonal-group-label">呈现强度</span>
              <div
                className="pmx-seasonal-pill-row"
                role="radiogroup"
                aria-label="季节氛围呈现强度"
              >
                {INTENSITY_OPTIONS.map((opt) => {
                  const active = seasonal.intensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-pmx-seasonal-intensity={opt.id}
                      className={`pmx-seasonal-pill${active ? " is-active" : ""}`}
                      onClick={() => patchSeasonal({ intensity: opt.id })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pmx-seasonal-control-group">
              <span className="pmx-seasonal-group-label">节日彩蛋范围</span>
              <div className="pmx-seasonal-pill-row" role="radiogroup" aria-label="节日彩蛋范围">
                {SCOPE_OPTIONS.map((opt) => {
                  const active = seasonal.festivalScope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-pmx-seasonal-scope={opt.id}
                      className={`pmx-seasonal-pill${active ? " is-active" : ""}`}
                      onClick={() => patchSeasonal({ festivalScope: opt.id })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="pmx-seasonal-preview-panel">
            <div className="pmx-seasonal-preview-head">
              <span className="pmx-seasonal-group-label">
                实时场景预览（随时体验四季与中西节日）
              </span>
              <button
                type="button"
                className={`pmx-seasonal-pill${seasonal.previewOverride === null ? " is-active" : ""}`}
                data-pmx-seasonal-preview="auto"
                onClick={() => handlePreviewSelect(null)}
              >
                跟随真实时区日期
              </button>
            </div>

            <div className="pmx-seasonal-preview-row">
              <span className="pmx-seasonal-preview-tag">四季常态</span>
              <div className="pmx-seasonal-preview-chips">
                {seasonPresets.map((preset) => {
                  const active = seasonal.previewOverride === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-pmx-seasonal-preview={preset.id}
                      className={`pmx-seasonal-chip${active ? " is-active" : ""}`}
                      style={
                        active
                          ? { borderColor: preset.accentHex, color: preset.accentHex }
                          : undefined
                      }
                      onClick={() => handlePreviewSelect(active ? null : preset.id)}
                    >
                      <span className="pmx-seasonal-dot" style={{ background: preset.accentHex }} />
                      {preset.labelZh}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pmx-seasonal-preview-row">
              <span className="pmx-seasonal-preview-tag">中国传统</span>
              <div className="pmx-seasonal-preview-chips">
                {chinesePresets.map((preset) => {
                  const active = seasonal.previewOverride === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-pmx-seasonal-preview={preset.id}
                      className={`pmx-seasonal-chip${active ? " is-active" : ""}`}
                      style={
                        active
                          ? { borderColor: preset.accentHex, color: preset.accentHex }
                          : undefined
                      }
                      onClick={() => handlePreviewSelect(active ? null : preset.id)}
                    >
                      <span className="pmx-seasonal-dot" style={{ background: preset.accentHex }} />
                      {preset.labelZh}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pmx-seasonal-preview-row">
              <span className="pmx-seasonal-preview-tag">西方节日</span>
              <div className="pmx-seasonal-preview-chips">
                {westernPresets.map((preset) => {
                  const active = seasonal.previewOverride === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-pmx-seasonal-preview={preset.id}
                      className={`pmx-seasonal-chip${active ? " is-active" : ""}`}
                      style={
                        active
                          ? { borderColor: preset.accentHex, color: preset.accentHex }
                          : undefined
                      }
                      onClick={() => handlePreviewSelect(active ? null : preset.id)}
                    >
                      <span className="pmx-seasonal-dot" style={{ background: preset.accentHex }} />
                      {preset.labelZh}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
