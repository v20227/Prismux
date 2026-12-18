/**
 * Settings card for customizing the Prismux model-aware reasoning-effort slider:
 * - Interactive live draggable preview using local sample levels (Low / Medium / High)
 *   so users can test every animation, 5-row drag trail, and runner scale without mutating
 *   their active session's reasoning effort.
 * - Runner size slider (50%–125%, step 5%, tabular-nums readout, clear disabled state in orb mode).
 * - 12-option responsive appearance picker: Follow model, Plain orb, and 10 x 16-frame runners.
 *
 * Adapted with MIT attribution from HanaAyane/dsh-reasoning-effort v1.0.0
 * (Copyright (c) 2026 HanaAyane, MIT). Pure host visual layer (0 LLM token overhead).
 */

import { useCallback, useEffect, useId, useState, type CSSProperties } from "react";
import {
  DEFAULT_REASONING_SLIDER_CONFIG,
  type AppearanceConfig,
  type ReasoningSliderConfig,
} from "./types.js";
import { normalizeReasoningSliderConfig } from "./glassEngine.js";
import {
  getCachedReasoningRunnerSprite,
  loadAllReasoningRunnerSprites,
  normalizeDeepSeekDefaultRunner,
  REASONING_RUNNER_DESCRIPTORS,
  REASONING_RUNNER_FRAME_COUNT,
  REASONING_RUNNER_SIZE_LIMITS,
  type DeepSeekDefaultRunner,
  type ReasoningModelFamily,
  type ReasoningRunnerPreference,
} from "./reasoningEffort/modelThemeMeta.js";
import type { ReasoningRunnerId } from "./reasoningEffort/runnerSprites.js";
import { PrismuxReasoningEffortSlider } from "./reasoningEffort/PrismuxReasoningEffortSlider.js";

export interface ReasoningSliderCardProps {
  readonly config: AppearanceConfig;
  readonly onChange: (next: AppearanceConfig) => void;
  /** Optional active session model family for accurate "Follow model" preview (defaults to 'deepseek'). */
  readonly activeModelFamily?: ReasoningModelFamily | undefined;
  /** Compact variant for narrow 320–420px sidebars. */
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

const PREVIEW_SAMPLE_STOPS = ["low", "medium", "high"] as const;
const ORB_SIZE_DISABLED_REASON = "当前为普通光球模式，人物大小不适用";

function resolveBadgeLabel(slider: ReasoningSliderConfig): string {
  if (slider.preference === "off") {
    return "普通光球";
  }
  const deepseekDefault = normalizeDeepSeekDefaultRunner(slider.deepseekDefaultRunner);
  const name =
    slider.preference === "auto"
      ? deepseekDefault === "deepseek-winter"
        ? "跟随模型 · 冬装"
        : "跟随模型"
      : (REASONING_RUNNER_DESCRIPTORS.find((item) => item.id === slider.preference)?.labelZh ??
        slider.preference);
  return `${name} · ${slider.runnerSizePercent}%`;
}

export function ReasoningSliderCard({
  config,
  onChange,
  activeModelFamily = "deepseek",
  compact = false,
  className,
}: ReasoningSliderCardProps) {
  const sliderConfig = normalizeReasoningSliderConfig(
    config.reasoningSlider,
    DEFAULT_REASONING_SLIDER_CONFIG,
  );
  const deepseekDefaultRunner = normalizeDeepSeekDefaultRunner(sliderConfig.deepseekDefaultRunner);
  const [previewLevel, setPreviewLevel] = useState<string>("medium");
  const [sprites, setSprites] = useState<Partial<Record<ReasoningRunnerId, string>>>(() => {
    const initial: Partial<Record<ReasoningRunnerId, string>> = {};
    for (const item of REASONING_RUNNER_DESCRIPTORS) {
      const cached = getCachedReasoningRunnerSprite(item.id);
      if (cached) initial[item.id] = cached;
    }
    return initial;
  });

  const groupId = useId();
  const deepseekDefaultGroupId = useId();
  const sizeInputId = useId();
  const previewHintId = useId();
  const pickerDescId = useId();

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- loads lazy WebP preview sprite cache cleanly until card unmount
  useEffect(() => {
    let cancelled = false;
    void loadAllReasoningRunnerSprites()
      .then((loaded) => {
        if (!cancelled) {
          setSprites(loaded);
        }
      })
      .catch(() => {
        // Ignore preview thumbnail load failures cleanly.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const updateSlider = useCallback(
    (patch: Partial<ReasoningSliderConfig>) => {
      onChange({
        ...config,
        reasoningSlider: normalizeReasoningSliderConfig({
          ...sliderConfig,
          ...patch,
        }),
      });
    },
    [config, onChange, sliderConfig],
  );

  const handleSelectPreference = useCallback(
    (preference: ReasoningRunnerPreference) => {
      updateSlider({ preference });
    },
    [updateSlider],
  );

  const handleSizeChange = useCallback(
    (sizePercent: number) => {
      updateSlider({ runnerSizePercent: sizePercent });
    },
    [updateSlider],
  );

  const handleSelectDeepSeekDefault = useCallback(
    (nextDefault: DeepSeekDefaultRunner) => {
      updateSlider({ deepseekDefaultRunner: nextDefault });
    },
    [updateSlider],
  );

  const handleReset = useCallback(() => {
    onChange({
      ...config,
      reasoningSlider: { ...DEFAULT_REASONING_SLIDER_CONFIG },
    });
  }, [config, onChange]);

  const isPlainOrb = sliderConfig.preference === "off";
  const isFollowModel = sliderConfig.preference === "auto";
  const isDefault =
    sliderConfig.preference === DEFAULT_REASONING_SLIDER_CONFIG.preference &&
    sliderConfig.runnerSizePercent === DEFAULT_REASONING_SLIDER_CONFIG.runnerSizePercent &&
    deepseekDefaultRunner ===
      normalizeDeepSeekDefaultRunner(DEFAULT_REASONING_SLIDER_CONFIG.deepseekDefaultRunner);

  const badgeText = resolveBadgeLabel(sliderConfig);

  const content = (
    <>
      <div className="pmx-rs-preview-box" data-pmx-reasoning-slider-preview="1">
        <div className="pmx-rs-preview-head">
          <div className="pmx-rs-preview-copy">
            <span className="pmx-rs-preview-title">实时试拖预览</span>
            <span id={previewHintId} className="pmx-rs-preview-hint">
              在此拖动仅用于预览 16 帧加速、高速气流尾迹 /
              冬装雪花与缩放效果，不会改动当前会话的推理强度。
            </span>
          </div>
          <button
            type="button"
            className="pbtn sm"
            disabled={isDefault}
            aria-disabled={isDefault ? "true" : undefined}
            aria-label={
              isDefault
                ? "恢复默认配置（当前已是跟随模型 · 100%）"
                : "恢复默认配置（跟随模型 · 100%）"
            }
            data-pmx-reasoning-slider-reset="1"
            onClick={handleReset}
          >
            恢复默认
          </button>
        </div>

        <label
          className={["pmx-gz-slider-row", "pmx-rs-size-row", isPlainOrb ? "is-disabled" : ""]
            .filter(Boolean)
            .join(" ")}
          htmlFor={sizeInputId}
        >
          <span className="pmx-gz-slider-lbl">人物大小</span>
          <input
            id={sizeInputId}
            type="range"
            className="rng"
            min={REASONING_RUNNER_SIZE_LIMITS.min}
            max={REASONING_RUNNER_SIZE_LIMITS.max}
            step={REASONING_RUNNER_SIZE_LIMITS.step}
            value={sliderConfig.runnerSizePercent}
            disabled={isPlainOrb}
            aria-disabled={isPlainOrb ? "true" : undefined}
            aria-valuetext={`${sliderConfig.runnerSizePercent}%`}
            aria-label={isPlainOrb ? `人物大小（${ORB_SIZE_DISABLED_REASON}）` : "人物大小"}
            data-pmx-reasoning-size-slider="1"
            onChange={(event) => handleSizeChange(Number(event.currentTarget.value))}
          />
          <output htmlFor={sizeInputId} className="rv pmx-rs-size-val">
            {sliderConfig.runnerSizePercent}%
          </output>
        </label>
        {isPlainOrb ? (
          <p className="pmx-rs-disabled-note" role="note">
            {ORB_SIZE_DISABLED_REASON}；切换为「跟随模型」或任意奔跑角色后即可调节 50%–125% 尺寸。
          </p>
        ) : null}

        <div className="pmx-rs-preview-stage" aria-describedby={previewHintId}>
          <PrismuxReasoningEffortSlider
            themeFamily={activeModelFamily}
            runnerPreference={sliderConfig.preference}
            runnerSizePercent={sliderConfig.runnerSizePercent}
            deepseekDefaultRunner={deepseekDefaultRunner}
            options={PREVIEW_SAMPLE_STOPS}
            value={previewLevel}
            onChange={setPreviewLevel}
            locale="zh"
            label="预览滑块"
            showStops
            compact={compact}
            ariaLabel="推理强度滑块预览"
          />
        </div>
      </div>

      <fieldset className="pmx-rs-picker" aria-describedby={pickerDescId}>
        <legend className="pmx-rs-picker-legend">滑块形象与轨道主题</legend>
        <p id={pickerDescId} className="pmx-rs-picker-desc">
          「跟随模型」自动识别 9
          大模型家族；手动固定角色后，其形象、轨道与拖尾配色将应用于全部模型（纯宿主渲染，0 Token
          开销）。
        </p>

        <div className="pmx-rs-mode-row" role="radiogroup" aria-label="滑块外观模式">
          {(
            [
              { id: "auto", title: "跟随模型", note: "按模型自动匹配 9 大家族" },
              {
                id: "off",
                title: "普通滑块",
                note: "极简发光圆球 + 家族轨道（可在模型选择器左下角快速切换）",
              },
            ] as const
          ).map((modeOption) => {
            const checked = sliderConfig.preference === modeOption.id;
            return (
              <label key={modeOption.id} className="pmx-rs-mode-card">
                <input
                  type="radio"
                  name={groupId}
                  value={modeOption.id}
                  checked={checked}
                  data-pmx-reasoning-choice={modeOption.id}
                  onChange={() => handleSelectPreference(modeOption.id)}
                />
                <span className="pmx-rs-mode-card-body">
                  <span className="pmx-rs-mode-card-title">{modeOption.title}</span>
                  <span className="pmx-rs-mode-card-note">{modeOption.note}</span>
                </span>
              </label>
            );
          })}
        </div>

        {/* DeepSeek Default Outfit Switcher (Ordinary vs Winter Snowflake) */}
        <div
          className={["pmx-rs-deepseek-default", isFollowModel ? "is-active" : "is-standby"].join(
            " ",
          )}
          data-pmx-deepseek-default-section="1"
        >
          <div className="pmx-rs-deepseek-default-copy">
            <div className="pmx-rs-deepseek-default-title-row">
              <span className="pmx-rs-deepseek-default-title">DeepSeek 默认形象</span>
              <span className="pmx-rs-deepseek-default-tag">
                {isFollowModel ? "跟随模型已生效" : "切回「跟随模型」时生效"}
              </span>
            </div>
            <span className="pmx-rs-deepseek-default-note">
              命中 DeepSeek
              系列模型时，默认启用普通大肥鱼（海蓝音速尾迹），也可切换为冬装大肥鱼（六角晶体飘雪）；其余未适配模型默认使用冬装大肥鱼。
            </span>
          </div>
          <div className="pmx-rs-deepseek-pills" role="radiogroup" aria-label="DeepSeek 默认形象">
            {(
              [
                { id: "deepseek", label: "普通 · 大肥鱼" },
                { id: "deepseek-winter", label: "冬装 · 六角飘雪" },
              ] as const
            ).map((opt) => {
              const selected = deepseekDefaultRunner === opt.id;
              return (
                <label
                  key={opt.id}
                  className={["pmx-rs-deepseek-pill", selected ? "is-selected" : ""]
                    .filter(Boolean)
                    .join(" ")}
                >
                  <input
                    type="radio"
                    name={deepseekDefaultGroupId}
                    value={opt.id}
                    checked={selected}
                    data-pmx-deepseek-default={opt.id}
                    onChange={() => handleSelectDeepSeekDefault(opt.id)}
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="pmx-rs-runner-grid">
          {REASONING_RUNNER_DESCRIPTORS.map((runner) => {
            const checked = sliderConfig.preference === runner.id;
            const isDeepSeekDefaultBadge =
              isFollowModel &&
              (runner.id === "deepseek" || runner.id === "deepseek-winter") &&
              runner.id === deepseekDefaultRunner;
            const spriteUri = sprites[runner.id];
            const thumbStyle = spriteUri
              ? ({
                  backgroundImage: `url("${spriteUri}")`,
                  backgroundSize: `${REASONING_RUNNER_FRAME_COUNT * 100}% 100%`,
                } as CSSProperties)
              : undefined;
            return (
              <label key={runner.id} className="pmx-rs-runner-card">
                <input
                  type="radio"
                  name={groupId}
                  value={runner.id}
                  checked={checked}
                  data-pmx-reasoning-choice={runner.id}
                  onChange={() => handleSelectPreference(runner.id)}
                />
                <span className="pmx-rs-runner-card-body">
                  {isDeepSeekDefaultBadge ? (
                    <span
                      className="pmx-rs-runner-default-pill"
                      data-pmx-deepseek-default-badge={runner.id}
                    >
                      默认
                    </span>
                  ) : null}
                  <span
                    className="pmx-rs-runner-thumb"
                    data-pmx-runner-thumb={runner.id}
                    style={thumbStyle}
                    aria-hidden="true"
                  />
                  <span className="pmx-rs-runner-name">{runner.labelZh}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
    </>
  );

  if (compact) {
    return (
      <section
        className={["pmx-inline-section", "pmx-rs-card", "is-compact", className ?? ""]
          .filter(Boolean)
          .join(" ")}
        data-pmx-reasoning-slider-section="1"
      >
        <div className="pmx-inline-section__head">
          <span className="pmx-inline-section__title">思考强度滑块</span>
          <span className="pmx-inline-section__hint">{badgeText}</span>
        </div>
        {content}
      </section>
    );
  }

  return (
    <section
      className={["pmx-appearance", "ilook-sec-card", "pmx-rs-card", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      data-pmx-reasoning-slider-section="1"
    >
      <div className="ilook-hero-head">
        <div className="ilook-box-head">
          <span className="ilook-box-title">思考强度滑块（Reasoning Effort Slider）</span>
          <span className="ilook-box-note">
            自定义 9 大模型家族、10 款 16 帧奔跑小人形象与 50%–125%
            人物缩放，并可实时试拖体验流光拖尾。
          </span>
        </div>
        <span className="ilook-hero-badge" data-pmx-reasoning-slider-badge="1">
          {badgeText}
        </span>
      </div>
      {content}
    </section>
  );
}
