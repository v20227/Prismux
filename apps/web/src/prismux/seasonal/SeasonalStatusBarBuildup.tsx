/**
 * Status-bar top-edge seasonal natural buildup (snowdrift in winter, fallen leaves in autumn,
 * sakura petals in spring, shimmering dew/firefly droplets in summer) dynamically scaled by
 * active thread context usage ratio [0..100%], plus a subtle solar-term / festival micro-badge.
 *
 * When the conversation compacts (context ratio drops sharply), the buildup visibly shakes
 * off loose snow/leaves/petals and smoothly settles back to the post-compaction level!
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  computeSeasonalBuildupLevel,
  getSeasonalBridgeState,
  subscribeSeasonalBridge,
  triggerSeasonalPropInteraction,
} from "./seasonalSceneBridge";

export interface SeasonalStatusBarBuildupProps {
  /** Optional explicit override for deterministic preview/testing. */
  readonly contextRatioOverride?: number;
  readonly compactionPulseOverride?: boolean;
}

export function SeasonalStatusBarBuildup({
  contextRatioOverride,
  compactionPulseOverride = false,
}: SeasonalStatusBarBuildupProps = {}) {
  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );
  const [shaking, setShaking] = useState(false);

  const compactionSeq = bridge.contextBuildup.compactionSeq;
  useEffect(() => {
    if (compactionSeq === 0) return;
    setShaking(true);
    const timer = window.setTimeout(() => setShaking(false), 1_100);
    return () => window.clearTimeout(timer);
  }, [compactionSeq]);

  const { config, snapshot } = bridge;
  if (!snapshot.active || config.intensity === "badge-only") {
    return null;
  }

  const ratio =
    typeof contextRatioOverride === "number"
      ? Math.max(0, Math.min(1, contextRatioOverride))
      : bridge.contextBuildup.ratio;
  const level = computeSeasonalBuildupLevel(ratio);
  const isShaking = shaking || compactionPulseOverride;
  const kind = snapshot.accumulationKind;

  // Height scales smoothly with context usage (winter snow grows from 3px to 12px along status bar sill)
  const snowHeightPx = Math.round((3 + level * 9) * 10) / 10;
  const showIcicles = kind === "winter-snow" && ratio >= 0.45;
  const leafCount = Math.max(4, Math.round(4 + level * 14));

  return (
    <div
      aria-hidden="true"
      data-pmx-seasonal-buildup={kind}
      data-pmx-seasonal-buildup-level={level.toFixed(2)}
      data-pmx-seasonal-compacting={isShaking ? "1" : "0"}
      className="pointer-events-none absolute inset-x-0 -top-[10px] z-10 h-[12px] overflow-visible select-none"
    >
      {kind === "winter-snow" ? (
        <svg
          width="100%"
          height="14"
          viewBox="0 0 1200 14"
          preserveAspectRatio="none"
          className={isShaking ? "pmx-sbuildup-shake" : undefined}
          style={{
            display: "block",
            transformOrigin: "bottom center",
            transform: `scaleY(${(snowHeightPx / 12).toFixed(3)})`,
            transition: "transform 460ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
        >
          <defs>
            <linearGradient id="pmx-snow-drift" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.94" />
              <stop offset="68%" stopColor="#e0f2fe" stopOpacity="0.86" />
              <stop offset="100%" stopColor="#bae6fd" stopOpacity="0.45" />
            </linearGradient>
          </defs>
          {/* Undulating snowdrifts across the entire taskbar rim */}
          <path
            d="M0 14 L0 9 Q45 3 95 8 T200 6 Q260 1 325 7 T460 5 Q535 1 610 8 T755 5 Q830 0.5 910 7 T1055 4 Q1130 1.5 1200 7 L1200 14 Z"
            fill="url(#pmx-snow-drift)"
          />
          <path
            d="M0 14 L0 11 Q65 6.5 135 10 T280 9 Q370 5.5 470 10 T675 8.5 Q785 5 895 10 T1110 8.5 L1200 10 L1200 14 Z"
            fill="rgba(255,255,255,0.62)"
          />
          {showIcicles ? (
            <g fill="rgba(186,230,253,0.72)">
              <polygon points="118,12 121,12 119.5,14" />
              <polygon points="392,12 396,12 394,14" />
              <polygon points="738,12 742,12 740,14" />
              <polygon points="1032,12 1036,12 1034,14" />
            </g>
          ) : null}
        </svg>
      ) : null}

      {kind === "autumn-leaves" ? (
        <svg
          width="100%"
          height="12"
          viewBox="0 0 1200 12"
          preserveAspectRatio="none"
          className={isShaking ? "pmx-sbuildup-shake" : undefined}
          style={{ display: "block", transition: "opacity 420ms ease" }}
        >
          {Array.from({ length: leafCount }, (_, idx) => {
            const x = ((idx * 173 + 38) % 1140) + 25;
            const y = 7 + ((idx * 17) % 4);
            const rot = ((idx * 47) % 50) - 25;
            const colors = ["#ef4444", "#f97316", "#f59e0b", "#eab308", "#dc2626"];
            const fill = colors[idx % colors.length]!;
            return (
              <ellipse
                key={idx}
                cx={x}
                cy={y}
                rx={6 + (idx % 4)}
                ry={2.8 + (idx % 2) * 0.8}
                fill={fill}
                opacity={0.78}
                transform={`rotate(${rot} ${x} ${y})`}
              />
            );
          })}
        </svg>
      ) : null}

      {kind === "sakura-petals" ? (
        <svg
          width="100%"
          height="12"
          viewBox="0 0 1200 12"
          preserveAspectRatio="none"
          className={isShaking ? "pmx-sbuildup-shake" : undefined}
          style={{ display: "block", transition: "opacity 420ms ease" }}
        >
          {Array.from({ length: leafCount }, (_, idx) => {
            const x = ((idx * 191 + 42) % 1130) + 30;
            const y = 7.5 + ((idx * 13) % 3);
            const rot = ((idx * 37) % 60) - 30;
            const fill = idx % 2 === 0 ? "#fbcfe8" : "#f9a8d4";
            return (
              <ellipse
                key={idx}
                cx={x}
                cy={y}
                rx={5 + (idx % 3)}
                ry={2.3}
                fill={fill}
                opacity={0.82}
                transform={`rotate(${rot} ${x} ${y})`}
              />
            );
          })}
        </svg>
      ) : null}

      {kind === "summer-dew" ? (
        <svg
          width="100%"
          height="12"
          viewBox="0 0 1200 12"
          preserveAspectRatio="none"
          className={isShaking ? "pmx-sbuildup-shake" : undefined}
          style={{ display: "block", transition: "opacity 420ms ease" }}
        >
          {Array.from({ length: Math.max(4, Math.round(leafCount * 0.85)) }, (_, idx) => {
            const x = ((idx * 211 + 55) % 1120) + 35;
            const y = 8 + (idx % 3);
            const isFirefly = idx % 3 === 0;
            return (
              <g key={idx}>
                <circle
                  cx={x}
                  cy={y}
                  r={isFirefly ? 4.2 : 2.8}
                  fill={isFirefly ? "rgba(253,224,71,0.34)" : "rgba(56,189,248,0.28)"}
                />
                <circle
                  cx={x}
                  cy={y}
                  r={isFirefly ? 1.8 : 1.4}
                  fill={isFirefly ? "#fef08a" : "#7dd3fc"}
                />
              </g>
            );
          })}
        </svg>
      ) : null}
    </div>
  );
}

/**
 * Compact status-bar solar term / festival badge (0 Token).
 * Clicking triggers the active seasonal/festival prop interaction or opens a tiny festive greeting.
 */
export function SeasonalStatusBarBadge() {
  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );
  const { snapshot, contextBuildup } = bridge;
  if (!snapshot.active) return null;

  const ctxHint =
    contextBuildup.contextPercent !== null
      ? ` · ${snapshot.season.accumulationLabelZh} ${Math.round(contextBuildup.contextPercent)}%`
      : "";
  const titleText = `${snapshot.badgeZh}（${snapshot.solarTerm.nameZh}${snapshot.lunarDate ? ` · ${snapshot.lunarDate.labelZh}` : ""}）\n${snapshot.greetingZh}${ctxHint}\n点击触发屋檐互动彩蛋`;

  return (
    <button
      type="button"
      data-testid="status-bar-seasonal-badge"
      data-pmx-seasonal-badge="1"
      title={titleText}
      onClick={() => triggerSeasonalPropInteraction({ actor: "user", action: "status-bar-tap" })}
      className="inline-flex h-4 cursor-pointer items-center gap-1 rounded-sm px-1.5 text-[10.5px] font-medium text-foreground/85 transition-colors hover:bg-accent/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full"
        style={{
          backgroundColor: snapshot.accentHex,
          boxShadow: `0 0 6px ${snapshot.accentHex}`,
        }}
      />
      <span className="truncate max-w-[110px]">{snapshot.badgeZh}</span>
    </button>
  );
}
