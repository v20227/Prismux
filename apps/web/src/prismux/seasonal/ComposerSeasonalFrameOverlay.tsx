/**
 * AGY-inspired Composer Seasonal Frame & Context-Linked Roof Buildup Overlay.
 *
 * Renders two strictly `pointer-events-none` visual layers on `<ComposerSurface.Main>`:
 * 1. Top-edge natural buildup (winter snowdrift & micro-icicles, autumn layered maple/ginkgo leaves,
 *    spring sakura petals, summer dewdrops & fireflies) scaled continuously by live thread context
 *    usage ratio (`0%..100%`) and shaking loose cleanly upon context compaction.
 * 2. Inner corner/edge crystalline or botanical inlays (winter dendritic ice-crystal frost lattice,
 *    autumn maple leaf vein inlays, spring sakura corner blooms, summer condensation water beads,
 *    plus restrained festival corner ornaments) that intensify organically with context usage without
 *    ever obstructing text input or composer controls.
 */

import { useEffect, useId, useState, useSyncExternalStore } from "react";
import {
  computeSeasonalBuildupLevel,
  getSeasonalBridgeState,
  subscribeSeasonalBridge,
} from "./seasonalSceneBridge";

export interface ComposerSeasonalFrameOverlayProps {
  /** Hide top roof buildup when an attached drawer / pinned queue sits directly on top of the composer. */
  readonly hideRoofBuildup?: boolean;
  /** Optional explicit ratio override for deterministic previews/tests. */
  readonly contextRatioOverride?: number;
  readonly compactionPulseOverride?: boolean;
}

const AUTUMN_LEAF_COLORS = ["#ef4444", "#f97316", "#f59e0b", "#dc2626", "#eab308"] as const;
const SAKURA_PETAL_COLORS = ["#fbcfe8", "#f9a8d4", "#fce7f3", "#f472b6"] as const;

function MapleLeafPath({
  cx,
  cy,
  scale,
  rot,
  fill,
  opacity,
}: {
  readonly cx: number;
  readonly cy: number;
  readonly scale: number;
  readonly rot: number;
  readonly fill: string;
  readonly opacity: number;
}) {
  return (
    <g transform={`translate(${cx} ${cy}) rotate(${rot}) scale(${scale})`} opacity={opacity}>
      <path
        d="M0 -8 L1.8 -3.4 L6.4 -5 L4 -0.8 L7.8 1.5 L2.8 2.4 L3.5 5.4 L0 3.6 L-3.5 5.4 L-2.8 2.4 L-7.8 1.5 L-4 -0.8 L-6.4 -5 L-1.8 -3.4 Z"
        fill={fill}
      />
      <path
        d="M0 3.4 L0 7.4"
        stroke={fill}
        strokeWidth="0.9"
        strokeLinecap="round"
        opacity="0.85"
      />
    </g>
  );
}

function FrostCrystalBranch({
  x,
  y,
  scale,
  rot,
  opacity,
}: {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rot: number;
  readonly opacity: number;
}) {
  return (
    <g
      transform={`translate(${x} ${y}) rotate(${rot}) scale(${scale})`}
      stroke="rgba(224, 242, 254, 0.9)"
      strokeLinecap="round"
      fill="none"
      opacity={opacity}
    >
      {/* 6-fold snow crystal core + dendritic barbs */}
      <path d="M0 -18 L0 18 M-15.6 -9 L15.6 9 M-15.6 9 L15.6 -9" strokeWidth="1.05" />
      <path
        d="M-3.5 -12 L0 -8.5 L3.5 -12 M-3.5 12 L0 8.5 L3.5 12 M-11.5 -3.5 L-7.5 -4.4 L-8.6 -8.4 M11.5 3.5 L7.5 4.4 L8.6 8.4 M-11.5 3.5 L-7.5 4.4 L-8.6 8.4 M11.5 -3.5 L7.5 -4.4 L8.6 -8.4"
        strokeWidth="0.78"
      />
      <circle cx="0" cy="0" r="1.8" fill="rgba(255,255,255,0.85)" stroke="none" />
    </g>
  );
}

export function ComposerSeasonalFrameOverlay(props: ComposerSeasonalFrameOverlayProps) {
  const { hideRoofBuildup = false, contextRatioOverride, compactionPulseOverride = false } = props;
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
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
  const festivalId = snapshot.festival?.id ?? null;

  // Dynamic growth factors driven by live context fill ratio
  const snowScaleY = Number(((3.4 + level * 8.6) / 12).toFixed(3));
  const showIcicles = kind === "winter-snow" && ratio >= 0.45;
  const roofItemCount = Math.max(4, Math.round(4 + level * 14));
  const cornerOpacity = Number((0.24 + level * 0.56).toFixed(3));
  const frostSpread = Number((0.72 + level * 0.38).toFixed(3));

  return (
    <>
      {/* Layer A: Top-edge context-linked seasonal pileup right along the composer rim */}
      {!hideRoofBuildup ? (
        <div
          aria-hidden="true"
          data-pmx-composer-seasonal-roof={kind}
          data-pmx-composer-seasonal-level={level.toFixed(2)}
          data-pmx-composer-seasonal-compacting={isShaking ? "1" : "0"}
          className="pointer-events-none absolute inset-x-[16px] -top-[10px] z-20 h-[12px] overflow-visible select-none"
        >
          {kind === "winter-snow" ? (
            <svg
              width="100%"
              height="14"
              viewBox="0 0 1000 14"
              preserveAspectRatio="none"
              className={isShaking ? "pmx-sbuildup-shake" : undefined}
              style={{
                display: "block",
                transformOrigin: "bottom center",
                transform: `scaleY(${snowScaleY})`,
                transition: "transform 480ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              <defs>
                <linearGradient id={`pmx-cmp-snow-${uid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                  <stop offset="65%" stopColor="#e0f2fe" stopOpacity="0.9" />
                  <stop offset="100%" stopColor="#bae6fd" stopOpacity="0.52" />
                </linearGradient>
              </defs>
              <path
                d="M0 14 C16 9, 36 4, 72 7.5 C115 11.5, 142 2.5, 194 6.5 C244 10, 280 2, 336 7 C392 11.5, 434 2, 492 6 C546 9.5, 588 1.5, 646 6.8 C702 11, 742 2.2, 804 6.2 C860 9.8, 902 2.5, 954 6.8 C978 8.8, 992 11, 1000 14 Z"
                fill={`url(#pmx-cmp-snow-${uid})`}
              />
              <path
                d="M8 14 C48 9.5, 95 11.5, 148 8.8 C210 6, 264 11.2, 330 8.5 C398 5.8, 466 11, 536 8.4 C612 5.6, 682 11, 758 8.4 C832 5.8, 912 10.6, 992 14 Z"
                fill="rgba(255,255,255,0.68)"
              />
              {showIcicles ? (
                <g fill="rgba(186,230,253,0.78)">
                  <polygon points="86,12.2 89.5,12.2 87.8,15.5" />
                  <polygon points="274,12.2 278,12.2 276,16" />
                  <polygon points="528,12.2 531.5,12.2 529.8,15.2" />
                  <polygon points="784,12.2 788,12.2 786,16" />
                  <polygon points="914,12.2 917.2,12.2 915.6,15" />
                </g>
              ) : null}
            </svg>
          ) : null}

          {kind === "autumn-leaves" ? (
            <svg
              width="100%"
              height="16"
              viewBox="0 0 1000 16"
              preserveAspectRatio="none"
              className={isShaking ? "pmx-sbuildup-shake" : undefined}
              style={{
                display: "block",
                marginTop: -2,
                transition: "opacity 420ms ease",
              }}
            >
              {Array.from({ length: roofItemCount }, (_, idx) => {
                const x = ((idx * 157 + 34) % 932) + 34;
                const y = 9.5 + ((idx * 13) % 4);
                const rot = ((idx * 53) % 70) - 35;
                const scale = 0.65 + (idx % 3) * 0.14 + level * 0.16;
                const fill = AUTUMN_LEAF_COLORS[idx % AUTUMN_LEAF_COLORS.length]!;
                return (
                  <MapleLeafPath
                    key={idx}
                    cx={x}
                    cy={y}
                    scale={scale}
                    rot={rot}
                    fill={fill}
                    opacity={0.86}
                  />
                );
              })}
            </svg>
          ) : null}

          {kind === "sakura-petals" ? (
            <svg
              width="100%"
              height="14"
              viewBox="0 0 1000 14"
              preserveAspectRatio="none"
              className={isShaking ? "pmx-sbuildup-shake" : undefined}
              style={{ display: "block", transition: "opacity 420ms ease" }}
            >
              {Array.from({ length: roofItemCount }, (_, idx) => {
                const x = ((idx * 163 + 28) % 940) + 30;
                const y = 9 + ((idx * 11) % 3.5);
                const rot = ((idx * 41) % 64) - 32;
                const fill = SAKURA_PETAL_COLORS[idx % SAKURA_PETAL_COLORS.length]!;
                return (
                  <path
                    key={idx}
                    d={`M${x} ${y - 3.6} C${x + 4.4} ${y - 4.2}, ${x + 5.8} ${y + 0.6}, ${x} ${y + 3.2} C${x - 5.8} ${y + 0.6}, ${x - 4.4} ${y - 4.2}, ${x} ${y - 3.6} Z`}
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
              height="14"
              viewBox="0 0 1000 14"
              preserveAspectRatio="none"
              className={isShaking ? "pmx-sbuildup-shake" : undefined}
              style={{ display: "block", transition: "opacity 420ms ease" }}
            >
              {Array.from({ length: roofItemCount }, (_, idx) => {
                const x = ((idx * 149 + 36) % 930) + 35;
                const isFirefly = idx % 3 === 0;
                const y = isFirefly ? 6.5 + (idx % 3) : 10.5;
                return isFirefly ? (
                  <g key={idx}>
                    <circle cx={x} cy={y} r={3.6} fill="#fef08a" opacity={0.28 + level * 0.2} />
                    <circle cx={x} cy={y} r={1.6} fill="#fef9c3" opacity={0.92} />
                  </g>
                ) : (
                  <g key={idx}>
                    <ellipse cx={x} cy={y} rx={4.2} ry={2.2} fill="rgba(125, 211, 252, 0.56)" />
                    <circle cx={x - 1.2} cy={y - 0.6} r={0.8} fill="rgba(255,255,255,0.88)" />
                  </g>
                );
              })}
            </svg>
          ) : null}
        </div>
      ) : null}

      {/* Layer B: Inner rounded-frame crystalline frost / maple / sakura / dew corner inlays */}
      <div
        aria-hidden="true"
        data-pmx-composer-seasonal-frame={kind}
        data-pmx-composer-seasonal-festival={festivalId ?? ""}
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[inherit] select-none"
      >
        {kind === "winter-snow" ? (
          <>
            {/* Icy crystalline radial corner mist creeping inward as context grows */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "inherit",
                opacity: cornerOpacity,
                transition: "opacity 480ms ease",
                background:
                  "radial-gradient(148px 92px at 100% 10%, rgba(224,242,254,0.26), rgba(186,230,253,0.08) 54%, transparent 78%), radial-gradient(126px 86px at 0% 94%, rgba(224,242,254,0.22), rgba(186,230,253,0.07) 52%, transparent 78%), radial-gradient(110px 66px at 100% 96%, rgba(186,230,253,0.18), transparent 74%)",
                boxShadow:
                  "inset 0 1px 0 rgba(224,242,254,0.34), inset -1px 0 0 rgba(186,230,253,0.22), inset 1px 0 0 rgba(186,230,253,0.18)",
              }}
            />
            {/* Right-edge dendritic snowflake crystal lattice (渐冻晶格) */}
            <svg
              width="148"
              height="104"
              viewBox="0 0 148 104"
              fill="none"
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                opacity: cornerOpacity,
                transformOrigin: "top right",
                transform: `scale(${frostSpread})`,
                transition: "opacity 480ms ease, transform 520ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              {/* Delicate frost fern / ice-fracture veins */}
              <path
                d="M148 2 L116 26 L128 38 M148 18 L108 12 L94 24 M144 46 L112 58 L124 72 M136 8 L124 44 L98 52 M148 70 L122 86"
                stroke="rgba(224, 242, 254, 0.42)"
                strokeWidth="0.9"
                strokeLinecap="round"
              />
              <path
                d="M146 6 L126 18 L132 28 M116 26 L104 34 M124 44 L138 56 M112 58 L98 62"
                stroke="rgba(255, 255, 255, 0.36)"
                strokeWidth="0.7"
                strokeLinecap="round"
              />
              <FrostCrystalBranch x={126} y={24} scale={0.78} rot={14} opacity={0.72} />
              <FrostCrystalBranch x={102} y={14} scale={0.44} rot={32} opacity={0.54} />
              <FrostCrystalBranch x={132} y={64} scale={0.58} rot={-18} opacity={0.62} />
              {/* Fine crystalline rime speckles */}
              <circle cx="88" cy="18" r="1.1" fill="rgba(255,255,255,0.65)" />
              <circle cx="114" cy="40" r="1.3" fill="rgba(224,242,254,0.72)" />
              <circle cx="104" cy="68" r="0.9" fill="rgba(255,255,255,0.58)" />
              <circle cx="138" cy="84" r="1.2" fill="rgba(224,242,254,0.68)" />
              {festivalId === "christmas" ? (
                <>
                  {/* Christmas pine-gold micro-twinkle nestled in the winter frost */}
                  <circle cx="118" cy="12" r="1.6" fill="#fde047" opacity="0.82" />
                  <circle cx="138" cy="42" r="1.5" fill="#ef4444" opacity="0.78" />
                  <circle cx="122" cy="76" r="1.5" fill="#22c55e" opacity="0.78" />
                </>
              ) : null}
            </svg>
            {/* Bottom-left counter-balanced frost filigree */}
            <svg
              width="120"
              height="84"
              viewBox="0 0 120 84"
              fill="none"
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                opacity: Number((cornerOpacity * 0.88).toFixed(3)),
                transformOrigin: "bottom left",
                transform: `scale(${frostSpread})`,
                transition: "opacity 480ms ease, transform 520ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              <path
                d="M0 82 L28 60 L18 46 M0 64 L36 70 L52 58 M10 84 L26 42 L48 36"
                stroke="rgba(224, 242, 254, 0.38)"
                strokeWidth="0.85"
                strokeLinecap="round"
              />
              <FrostCrystalBranch x={22} y={62} scale={0.68} rot={-22} opacity={0.68} />
              <FrostCrystalBranch x={44} y={72} scale={0.38} rot={18} opacity={0.48} />
              <circle cx="58" cy="64" r="1" fill="rgba(255,255,255,0.62)" />
              <circle cx="16" cy="36" r="1.1" fill="rgba(224,242,254,0.65)" />
            </svg>
          </>
        ) : null}

        {kind === "autumn-leaves" ? (
          <>
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "inherit",
                opacity: cornerOpacity,
                transition: "opacity 480ms ease",
                background:
                  "radial-gradient(156px 96px at 100% 10%, rgba(249,115,22,0.18), rgba(245,158,11,0.06) 56%, transparent 80%), radial-gradient(132px 86px at 0% 94%, rgba(239,68,68,0.15), transparent 76%)",
                boxShadow:
                  "inset 0 1px 0 rgba(251,146,60,0.28), inset -1px 0 0 rgba(245,158,11,0.18)",
              }}
            />
            <svg
              width="144"
              height="96"
              viewBox="0 0 144 96"
              fill="none"
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                opacity: cornerOpacity,
                transformOrigin: "top right",
                transform: `scale(${frostSpread})`,
                transition: "opacity 480ms ease, transform 520ms ease",
              }}
            >
              <MapleLeafPath cx={124} cy={22} scale={1.9} rot={-24} fill="#ea580c" opacity={0.44} />
              <MapleLeafPath cx={102} cy={14} scale={1.15} rot={18} fill="#f59e0b" opacity={0.4} />
              <MapleLeafPath cx={132} cy={52} scale={1.35} rot={34} fill="#dc2626" opacity={0.38} />
              {festivalId === "halloween" ? (
                /* Delicate spooky cobweb corner strands for Halloween */
                <path
                  d="M144 0 L108 32 M144 0 L124 44 M144 0 L98 14 M114 8 Q120 18 128 24 M104 16 Q114 28 124 38"
                  stroke="rgba(192, 132, 252, 0.42)"
                  strokeWidth="0.8"
                  fill="none"
                />
              ) : null}
            </svg>
            <svg
              width="112"
              height="76"
              viewBox="0 0 112 76"
              fill="none"
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                opacity: Number((cornerOpacity * 0.82).toFixed(3)),
                transformOrigin: "bottom left",
                transform: `scale(${frostSpread})`,
                transition: "opacity 480ms ease, transform 520ms ease",
              }}
            >
              <MapleLeafPath cx={20} cy={56} scale={1.65} rot={26} fill="#f97316" opacity={0.4} />
              <MapleLeafPath cx={44} cy={64} scale={1.05} rot={-18} fill="#eab308" opacity={0.36} />
            </svg>
          </>
        ) : null}

        {kind === "sakura-petals" ? (
          <>
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "inherit",
                opacity: cornerOpacity,
                transition: "opacity 480ms ease",
                background:
                  festivalId === "qingming"
                    ? "radial-gradient(144px 86px at 100% 10%, rgba(110,231,183,0.14), transparent 76%), radial-gradient(118px 72px at 0% 94%, rgba(52,211,153,0.11), transparent 74%)"
                    : "radial-gradient(148px 90px at 100% 10%, rgba(249,168,212,0.18), transparent 76%), radial-gradient(124px 78px at 0% 94%, rgba(251,207,232,0.14), transparent 74%)",
                boxShadow:
                  festivalId === "qingming"
                    ? "inset 0 1px 0 rgba(110,231,183,0.22)"
                    : "inset 0 1px 0 rgba(249,168,212,0.26)",
              }}
            />
            <svg
              width="138"
              height="90"
              viewBox="0 0 138 90"
              fill="none"
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                opacity: cornerOpacity,
                transformOrigin: "top right",
                transform: `scale(${frostSpread})`,
                transition: "opacity 480ms ease, transform 520ms ease",
              }}
            >
              {festivalId === "qingming" ? (
                /* Delicate willow branch & light spring rain lines for Qingming */
                <g stroke="rgba(110, 231, 183, 0.44)" strokeLinecap="round">
                  <path d="M138 4 Q118 24 108 58" strokeWidth="1.2" />
                  <path d="M130 14 Q122 34 118 68" strokeWidth="0.9" />
                  <ellipse
                    cx="116"
                    cy="28"
                    rx="4.5"
                    ry="1.6"
                    fill="rgba(52,211,153,0.42)"
                    stroke="none"
                    transform="rotate(-38 116 28)"
                  />
                  <ellipse
                    cx="111"
                    cy="44"
                    rx="4.2"
                    ry="1.5"
                    fill="rgba(110,231,183,0.4)"
                    stroke="none"
                    transform="rotate(-48 111 44)"
                  />
                  <line x1="94" y1="10" x2="90" y2="20" strokeWidth="0.75" opacity="0.5" />
                  <line x1="126" y1="42" x2="122" y2="54" strokeWidth="0.75" opacity="0.45" />
                </g>
              ) : (
                <g>
                  <path
                    d="M138 8 Q112 18 96 34"
                    stroke="rgba(244, 114, 182, 0.34)"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                  <circle cx="122" cy="18" r="5" fill="#f9a8d4" opacity="0.42" />
                  <circle cx="128" cy="24" r="4.2" fill="#fbcfe8" opacity="0.45" />
                  <circle cx="114" cy="26" r="4.5" fill="#fce7f3" opacity="0.42" />
                  <circle cx="121" cy="22" r="2" fill="#fde047" opacity="0.55" />
                  <ellipse
                    cx="98"
                    cy="38"
                    rx="4.8"
                    ry="2.4"
                    fill="#fbcfe8"
                    opacity="0.46"
                    transform="rotate(-28 98 38)"
                  />
                  <ellipse
                    cx="128"
                    cy="54"
                    rx="4.2"
                    ry="2.2"
                    fill="#f9a8d4"
                    opacity="0.38"
                    transform="rotate(24 128 54)"
                  />
                </g>
              )}
            </svg>
          </>
        ) : null}

        {kind === "summer-dew" ? (
          <>
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: "inherit",
                opacity: cornerOpacity,
                transition: "opacity 480ms ease",
                background:
                  "radial-gradient(144px 86px at 100% 12%, rgba(56,189,248,0.16), rgba(52,211,153,0.06) 54%, transparent 78%), radial-gradient(122px 76px at 0% 92%, rgba(125,211,252,0.13), transparent 74%)",
                boxShadow: "inset 0 1px 0 rgba(125,211,252,0.26)",
              }}
            />
            <svg
              width="136"
              height="88"
              viewBox="0 0 136 88"
              fill="none"
              style={{
                position: "absolute",
                top: 0,
                right: 0,
                opacity: cornerOpacity,
                transition: "opacity 480ms ease",
              }}
            >
              {/* Cool glass condensation droplets + firefly specks */}
              <circle
                cx="120"
                cy="20"
                r="4.4"
                fill="rgba(186,230,253,0.34)"
                stroke="rgba(224,242,254,0.52)"
                strokeWidth="0.7"
              />
              <circle cx="118.6" cy="18.6" r="1.2" fill="rgba(255,255,255,0.8)" />
              <circle
                cx="106"
                cy="32"
                r="2.8"
                fill="rgba(186,230,253,0.28)"
                stroke="rgba(224,242,254,0.45)"
                strokeWidth="0.6"
              />
              <circle
                cx="126"
                cy="48"
                r="3.4"
                fill="rgba(186,230,253,0.3)"
                stroke="rgba(224,242,254,0.48)"
                strokeWidth="0.65"
              />
              <circle cx="124.8" cy="46.8" r="1" fill="rgba(255,255,255,0.75)" />
              <circle cx="96" cy="16" r="3.2" fill="#fef08a" opacity="0.22" />
              <circle cx="96" cy="16" r="1.2" fill="#fef9c3" opacity="0.82" />
              <circle cx="116" cy="64" r="2.6" fill="#fef08a" opacity="0.2" />
              <circle cx="116" cy="64" r="1" fill="#fef9c3" opacity="0.78" />
            </svg>
          </>
        ) : null}

        {/* Spring Festival subtle gilded-crimson auspicious corner filigree */}
        {festivalId === "spring-festival" ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: "inherit",
              opacity: 0.42,
              background:
                "radial-gradient(140px 80px at 100% 0%, rgba(239,68,68,0.18), transparent 72%), radial-gradient(120px 72px at 0% 100%, rgba(251,191,36,0.15), transparent 72%)",
              boxShadow: "inset 0 0 0 1px rgba(251,191,36,0.24)",
            }}
          />
        ) : null}
      </div>
    </>
  );
}
