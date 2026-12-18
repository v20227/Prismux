import type { ReactNode } from "react";

export type MascotCardDisplayMode = "peek-first" | "full";
export type MascotCardPixelSize = 48 | 64 | 80;
export type MascotCardInstallState =
  | "loading"
  | "active"
  | "disabled"
  | "not-installed"
  | "offline";

export interface MascotCardConfig {
  readonly enabled: boolean;
  readonly mode: MascotCardDisplayMode;
  readonly sizePx: MascotCardPixelSize;
  readonly positionXRatio: number;
  readonly overrideHarnessId: string | null;
  readonly seasonalInteractionEnabled: boolean;
}

export interface MascotCardCatalogEntry {
  readonly harnessId: string;
  readonly displayName: string;
  readonly status: "ready" | "pending";
  readonly hasAtlas: boolean;
  readonly accentColor?: string;
}

export interface ComposerMascotCardProps {
  readonly id?: string;
  readonly installState: MascotCardInstallState;
  readonly config: MascotCardConfig;
  readonly catalog: ReadonlyArray<MascotCardCatalogEntry>;
  readonly defaultPositionRatio?: number;
  readonly onPatchConfig: (patch: Partial<MascotCardConfig>) => void;
  readonly onOpenPluginCenter?: () => void;
  /** Live active/detected harness ID so the card mirrors the roof mascot identity strip. */
  readonly detectedHarnessId?: string | null;
  readonly detectedHarnessLabel?: string | null;
  /** Optional host renderer for real AI brand logos (e.g. `<AgentBrandLogo />`). */
  readonly renderBrandIcon?: (harnessId: string, size: number) => ReactNode;
  /** Optional seasonal status & roof-prop trigger mirrored from the old quick menu. */
  readonly seasonalActive?: boolean;
  readonly seasonalBadgeLabel?: string | null;
  readonly seasonalPropLabel?: string | null;
  readonly canPlayWithSeasonalProp?: boolean;
  readonly onPlayWithSeasonalProp?: () => void;
  readonly onResetPosition?: () => void;
  readonly onRest?: () => void;
  /** Compact variant tailored for the narrow 320–420px right sidebar Extensions tab. */
  readonly compact?: boolean;
  readonly className?: string;
}

const MODE_OPTIONS: ReadonlyArray<{
  readonly id: MascotCardDisplayMode;
  readonly label: string;
}> = [
  { id: "peek-first", label: "探头优先" },
  { id: "full", label: "常驻站立" },
];

const SIZE_OPTIONS: ReadonlyArray<{
  readonly px: MascotCardPixelSize;
  readonly label: string;
}> = [
  { px: 48, label: "48px" },
  { px: 64, label: "64px" },
  { px: 80, label: "80px" },
];

/**
 * Pure presentational Composer Pixel Pet (灵檐像素伴宠) control card.
 * Shared by `/settings/appearance` ("拓展" tab) and right-sidebar ("拓展" tab).
 * Strictly omitted when the `composer-mascots` plugin is not installed (`installState === "not-installed"`).
 */
export function ComposerMascotCard({
  id,
  installState,
  config,
  catalog,
  defaultPositionRatio = 0.14,
  onPatchConfig,
  detectedHarnessId = null,
  detectedHarnessLabel = null,
  renderBrandIcon,
  seasonalActive = false,
  seasonalBadgeLabel = null,
  seasonalPropLabel = null,
  canPlayWithSeasonalProp = false,
  onPlayWithSeasonalProp,
  onResetPosition,
  onRest,
  compact = false,
  className,
}: ComposerMascotCardProps) {
  // Never render the Pet panel when the plugin is not installed or inactive.
  if (installState !== "active") {
    return null;
  }

  const readyMascots = catalog.filter((item) => item.status === "ready" && item.hasAtlas);
  const isOverridden = config.overrideHarnessId !== null;
  const effectiveDetectedId = detectedHarnessId ?? readyMascots[0]?.harnessId ?? "claude";
  const effectiveActiveId = config.overrideHarnessId ?? effectiveDetectedId;
  const activeEntry = readyMascots.find((item) => item.harnessId === effectiveActiveId) ?? null;
  const detectedEntry = readyMascots.find((item) => item.harnessId === effectiveDetectedId) ?? null;
  const activeLabel = activeEntry?.displayName ?? detectedHarnessLabel ?? effectiveActiveId;
  const detectedLabel = detectedEntry?.displayName ?? detectedHarnessLabel ?? effectiveDetectedId;

  const rootClassName = [
    compact ? "pmx-inline-section" : "pmx-appearance ilook-sec-card",
    "pmx-seasonal-card",
    "pmx-mascot-card",
    compact ? "is-compact" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      id={id}
      className={rootClassName}
      data-pmx-mascot-settings-card="1"
      data-pmx-mascot-install-state={installState}
      data-pmx-mascot-surface={compact ? "sidebar" : "settings"}
    >
      {/* Identity Header Strip: brand icon + active mascot name + Auto/Pinned pill + model count + toggle */}
      <div className="pmx-mascot-header">
        <div className="pmx-mascot-identity">
          <span className="pmx-mascot-brand-chip" aria-hidden="true">
            {renderBrandIcon ? (
              renderBrandIcon(effectiveActiveId, 16)
            ) : (
              <span
                className="pmx-seasonal-status-dot"
                style={{ background: "var(--pmx-accent, #5e9bff)" }}
              />
            )}
          </span>
          <div className="pmx-mascot-identity-copy">
            <div className="pmx-mascot-identity-row">
              <span className={compact ? "pmx-inline-section__title" : "ilook-box-title"}>
                {activeLabel}
              </span>
              <span className={`pmx-mascot-mode-pill${isOverridden ? " is-pinned" : ""}`}>
                {isOverridden ? "固定" : "自动"}
              </span>
            </div>
            {!compact ? (
              <span className="pmx-seasonal-meta-note">灵檐像素伴宠（Pet） · 跟随当前对话模型</span>
            ) : null}
          </div>
        </div>

        <div className="pmx-mascot-header-right">
          <span className="pmx-mascot-count-label">{`${readyMascots.length} 款模型`}</span>
          <button
            type="button"
            role="switch"
            aria-checked={config.enabled}
            aria-label="显示输入框顶檐伴宠"
            data-pmx-mascot-enabled-toggle="1"
            data-checked={config.enabled ? "1" : "0"}
            className="pmx-switch"
            onClick={() => onPatchConfig({ enabled: !config.enabled })}
          >
            <span className="pmx-switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>

      {config.enabled ? (
        <div className="pmx-mascot-body">
          {/* Auto-Follow Banner */}
          <button
            type="button"
            role="radio"
            aria-checked={!isOverridden}
            data-pmx-mascot-harness="auto"
            className={`pmx-mascot-auto-banner${!isOverridden ? " is-active" : ""}`}
            onClick={() => onPatchConfig({ overrideHarnessId: null })}
          >
            <span className="pmx-mascot-auto-left">
              <span className="pmx-mascot-auto-star" aria-hidden="true">
                ✦
              </span>
              <span>自动 · 跟随模型</span>
            </span>
            <span className="pmx-mascot-auto-right">
              {renderBrandIcon ? (
                <span className="pmx-mascot-chip-icon" aria-hidden="true">
                  {renderBrandIcon(effectiveDetectedId, 13)}
                </span>
              ) : null}
              <span>{detectedLabel}</span>
              {!isOverridden ? (
                <span className="pmx-mascot-check" aria-hidden="true">
                  ✓
                </span>
              ) : null}
            </span>
          </button>

          {/* 12 AI Companion Model Grid with real brand icons */}
          {readyMascots.length > 0 ? (
            <div
              className="pmx-mascot-model-grid"
              data-pmx-mascot-grid="1"
              role="radiogroup"
              aria-label="伴宠形象选择"
            >
              {readyMascots.map((entry) => {
                const isPinnedTarget = isOverridden && config.overrideHarnessId === entry.harnessId;
                const isAutoTarget = !isOverridden && effectiveDetectedId === entry.harnessId;
                return (
                  <button
                    key={entry.harnessId}
                    type="button"
                    role="radio"
                    aria-checked={isPinnedTarget}
                    aria-label={entry.displayName}
                    data-pmx-mascot-harness={entry.harnessId}
                    className={`pmx-mascot-model-chip${
                      isPinnedTarget ? " is-pinned" : isAutoTarget ? " is-auto-target" : ""
                    }`}
                    onClick={() =>
                      onPatchConfig({
                        overrideHarnessId: isPinnedTarget ? null : entry.harnessId,
                      })
                    }
                  >
                    {renderBrandIcon ? (
                      <span className="pmx-mascot-chip-icon" aria-hidden="true">
                        {renderBrandIcon(entry.harnessId, 14)}
                      </span>
                    ) : null}
                    <span className="pmx-mascot-chip-label">{entry.displayName}</span>
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Posture & Size Controls */}
          <div className="pmx-seasonal-controls-surface">
            <div className="pmx-seasonal-control-row">
              <span className="pmx-seasonal-group-label">栖息姿态</span>
              <div className="pmx-seasonal-seg" role="radiogroup" aria-label="栖息姿态">
                {MODE_OPTIONS.map((opt) => {
                  const active = config.mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-pmx-mascot-mode={opt.id}
                      className={`pmx-seasonal-seg-btn${active ? " is-active" : ""}`}
                      onClick={() => onPatchConfig({ mode: opt.id })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pmx-seasonal-control-divider" aria-hidden="true" />

            <div className="pmx-seasonal-control-row">
              <span className="pmx-seasonal-group-label">体型尺寸</span>
              <div className="pmx-seasonal-seg" role="radiogroup" aria-label="体型尺寸">
                {SIZE_OPTIONS.map((opt) => {
                  const active = config.sizePx === opt.px;
                  return (
                    <button
                      key={opt.px}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-pmx-mascot-size={opt.px}
                      className={`pmx-seasonal-seg-btn${active ? " is-active" : ""}`}
                      onClick={() => onPatchConfig({ sizePx: opt.px })}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Seasonal Interaction + Send Pet to Play */}
          <div className="pmx-seasonal-controls-surface">
            <div className="pmx-seasonal-control-row">
              <div className="pmx-mascot-seasonal-title">
                <span className="pmx-seasonal-group-label">节气互动</span>
                {seasonalActive && seasonalBadgeLabel ? (
                  <span className="pmx-seasonal-meta-pill">{seasonalBadgeLabel}</span>
                ) : null}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={config.seasonalInteractionEnabled}
                aria-label="伴宠节气与节日互动"
                data-pmx-mascot-seasonal-toggle="1"
                data-checked={config.seasonalInteractionEnabled ? "1" : "0"}
                className="pmx-switch"
                onClick={() =>
                  onPatchConfig({
                    seasonalInteractionEnabled: !config.seasonalInteractionEnabled,
                  })
                }
              >
                <span className="pmx-switch-thumb" aria-hidden="true" />
              </button>
            </div>

            {seasonalActive && config.seasonalInteractionEnabled && onPlayWithSeasonalProp ? (
              <button
                type="button"
                className="pmx-mascot-play-btn"
                data-pmx-mascot-play-prop="1"
                disabled={!canPlayWithSeasonalProp}
                onClick={onPlayWithSeasonalProp}
              >
                {seasonalPropLabel ? `派去玩「${seasonalPropLabel}」` : "派去互动屋檐小景"}
              </button>
            ) : null}
          </div>

          {/* Footer quick actions: Reset Position & Rest */}
          <div className="pmx-mascot-footer-actions">
            <button
              type="button"
              className="pmx-seasonal-action-btn"
              data-pmx-mascot-reset-position="1"
              onClick={() => {
                if (onResetPosition) {
                  onResetPosition();
                } else {
                  onPatchConfig({ positionXRatio: defaultPositionRatio });
                }
              }}
            >
              重置位置
            </button>
            <button
              type="button"
              className="pmx-seasonal-action-btn"
              data-pmx-mascot-rest="1"
              onClick={() => {
                if (onRest) {
                  onRest();
                } else {
                  onPatchConfig({ enabled: false });
                }
              }}
            >
              去休息
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
