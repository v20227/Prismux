/**
 * HiDPI transparent 128x128 WebP roof easter-egg sprites for all 16 seasonal/festival props.
 * Adds grounded contact shadows, hover tremble, click burst sparkles, and anti-flicker loading.
 */

import { useEffect, useRef, useState } from "react";
import type { SeasonalPropKind } from "@prismux/appearance";
import { SEASONAL_PROP_ASSETS } from "./seasonalAssetManifest";

export interface SeasonalPropArtworkProps {
  readonly kind: SeasonalPropKind;
  /** True during user click or pet interaction burst (~1.6s). */
  readonly bursting?: boolean;
  /** Optional width/height override (defaults to 58x58 crisp display). */
  readonly sizePx?: number;
}

type BurstParticleShape = "star" | "petal" | "snow" | "heart" | "spark";

interface PropVisualMeta {
  readonly idleClass: "pmx-sprop-breathe" | "pmx-sprop-sway" | "pmx-sprop-hop";
  readonly burstClass: "pmx-sprop-shake" | "pmx-sprop-hop";
  readonly glowColor: string;
  readonly shadowColor: string;
  readonly burstColors: readonly [string, string, string, string];
  readonly burstShape: BurstParticleShape;
  readonly glyph: string;
}

const PROP_VISUAL_META: Readonly<Record<SeasonalPropKind, PropVisualMeta>> = {
  "christmas-tree": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(253, 224, 71, 0.34)",
    shadowColor: "rgba(30, 64, 115, 0.34)",
    burstColors: ["#fde047", "#ef4444", "#38bdf8", "#4ade80"],
    burstShape: "star",
    glyph: "★",
  },
  "spring-lantern": {
    idleClass: "pmx-sprop-sway",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(251, 146, 60, 0.36)",
    shadowColor: "rgba(127, 29, 29, 0.34)",
    burstColors: ["#fde047", "#ef4444", "#fb923c", "#fef3c7"],
    burstShape: "spark",
    glyph: "福",
  },
  "riddle-lantern": {
    idleClass: "pmx-sprop-sway",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(251, 146, 60, 0.34)",
    shadowColor: "rgba(124, 45, 18, 0.32)",
    burstColors: ["#fde047", "#fb923c", "#fef3c7", "#f97316"],
    burstShape: "spark",
    glyph: "谜",
  },
  "qingming-kite": {
    idleClass: "pmx-sprop-sway",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(52, 211, 153, 0.28)",
    shadowColor: "rgba(15, 118, 110, 0.28)",
    burstColors: ["#6ee7b7", "#34d399", "#bae6fd", "#a7f3d0"],
    burstShape: "petal",
    glyph: "柳",
  },
  "dragon-boat": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(16, 185, 129, 0.3)",
    shadowColor: "rgba(6, 78, 59, 0.34)",
    burstColors: ["#34d399", "#fbbf24", "#38bdf8", "#ef4444"],
    burstShape: "spark",
    glyph: "粽",
  },
  "qixi-bridge": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(167, 139, 250, 0.34)",
    shadowColor: "rgba(67, 56, 202, 0.3)",
    burstColors: ["#c4b5fd", "#f472b6", "#fef08a", "#7dd3fc"],
    burstShape: "star",
    glyph: "✦",
  },
  "mid-autumn-moon": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(251, 191, 36, 0.36)",
    shadowColor: "rgba(120, 53, 15, 0.34)",
    burstColors: ["#fef08a", "#fbbf24", "#fde68a", "#f59e0b"],
    burstShape: "star",
    glyph: "月",
  },
  "chongyang-chrysanthemum": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(250, 204, 21, 0.32)",
    shadowColor: "rgba(113, 63, 18, 0.32)",
    burstColors: ["#facc15", "#f59e0b", "#fde68a", "#ef4444"],
    burstShape: "petal",
    glyph: "菊",
  },
  "new-year-popper": {
    idleClass: "pmx-sprop-hop",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(250, 204, 21, 0.34)",
    shadowColor: "rgba(146, 64, 14, 0.3)",
    burstColors: ["#fde047", "#38bdf8", "#f472b6", "#34d399"],
    burstShape: "star",
    glyph: "✦",
  },
  "valentine-letter": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(251, 113, 133, 0.34)",
    shadowColor: "rgba(136, 19, 55, 0.3)",
    burstColors: ["#fb7185", "#f43f5e", "#fda4af", "#fde68a"],
    burstShape: "heart",
    glyph: "♥",
  },
  "easter-basket": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(192, 132, 252, 0.3)",
    shadowColor: "rgba(120, 53, 15, 0.3)",
    burstColors: ["#c084fc", "#6ee7b7", "#fbcfe8", "#fde047"],
    burstShape: "star",
    glyph: "✿",
  },
  "halloween-pumpkin": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(249, 115, 22, 0.36)",
    shadowColor: "rgba(88, 28, 135, 0.36)",
    burstColors: ["#f97316", "#c084fc", "#fde047", "#fb923c"],
    burstShape: "spark",
    glyph: "✦",
  },
  "spring-chime": {
    idleClass: "pmx-sprop-sway",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(244, 143, 177, 0.32)",
    shadowColor: "rgba(157, 23, 77, 0.26)",
    burstColors: ["#fbcfe8", "#f9a8d4", "#f472b6", "#fef08a"],
    burstShape: "petal",
    glyph: "春",
  },
  "summer-watermelon": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(56, 189, 248, 0.3)",
    shadowColor: "rgba(15, 118, 110, 0.3)",
    burstColors: ["#fef08a", "#7dd3fc", "#4ade80", "#fb7185"],
    burstShape: "spark",
    glyph: "夏",
  },
  "autumn-leaves-pile": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-shake",
    glowColor: "rgba(245, 158, 11, 0.32)",
    shadowColor: "rgba(124, 45, 18, 0.36)",
    burstColors: ["#ef4444", "#f97316", "#f59e0b", "#facc15"],
    burstShape: "petal",
    glyph: "枫",
  },
  "winter-snowman": {
    idleClass: "pmx-sprop-breathe",
    burstClass: "pmx-sprop-hop",
    glowColor: "rgba(147, 197, 253, 0.34)",
    shadowColor: "rgba(30, 64, 115, 0.34)",
    burstColors: ["#ffffff", "#e0f2fe", "#7dd3fc", "#fde047"],
    burstShape: "snow",
    glyph: "❄",
  },
};

const BURST_RAYS: readonly {
  readonly cx: number;
  readonly cy: number;
  readonly rot: number;
  readonly scale: number;
  readonly colorIdx: 0 | 1 | 2 | 3;
}[] = [
  { cx: 10, cy: 14, rot: -18, scale: 1.0, colorIdx: 0 },
  { cx: 54, cy: 12, rot: 22, scale: 1.05, colorIdx: 1 },
  { cx: 4, cy: 34, rot: -32, scale: 0.88, colorIdx: 2 },
  { cx: 60, cy: 32, rot: 28, scale: 0.92, colorIdx: 3 },
  { cx: 20, cy: 4, rot: -10, scale: 0.85, colorIdx: 3 },
  { cx: 44, cy: 5, rot: 14, scale: 0.9, colorIdx: 0 },
  { cx: 14, cy: 48, rot: -20, scale: 0.78, colorIdx: 1 },
  { cx: 52, cy: 46, rot: 24, scale: 0.8, colorIdx: 2 },
];

function BurstParticleGlyph({
  shape,
  color,
}: {
  readonly shape: BurstParticleShape;
  readonly color: string;
}) {
  switch (shape) {
    case "star":
      return (
        <path
          d="M0 -4.2 L1.1 -1.1 L4.2 0 L1.1 1.1 L0 4.2 L-1.1 1.1 L-4.2 0 L-1.1 -1.1 Z"
          fill={color}
        />
      );
    case "snow":
      return (
        <g stroke={color} strokeWidth="1.05" strokeLinecap="round">
          <line x1="0" y1="-3.8" x2="0" y2="3.8" />
          <line x1="-3.3" y1="-1.9" x2="3.3" y2="1.9" />
          <line x1="-3.3" y1="1.9" x2="3.3" y2="-1.9" />
          <circle cx="0" cy="0" r="1.1" fill={color} stroke="none" />
        </g>
      );
    case "petal":
      return (
        <path d="M0 -3.6 C2.6 -3.8 3.6 -0.4 0 3.4 C-3.6 -0.4 -2.6 -3.8 0 -3.6 Z" fill={color} />
      );
    case "heart":
      return (
        <path
          d="M0 -1.2 C-1.6 -3.4 -4.2 -1.8 -2.4 0.8 L0 3.4 L2.4 0.8 C4.2 -1.8 1.6 -3.4 0 -1.2 Z"
          fill={color}
        />
      );
    case "spark":
      return (
        <g>
          <circle cx="0" cy="0" r="2.1" fill={color} opacity="0.35" />
          <path
            d="M0 -3.4 L0.8 -0.8 L3.4 0 L0.8 0.8 L0 3.4 L-0.8 0.8 L-3.4 0 L-0.8 -0.8 Z"
            fill={color}
          />
        </g>
      );
  }
}

export function SeasonalPropArtwork({
  kind,
  bursting = false,
  sizePx = 58,
}: SeasonalPropArtworkProps) {
  const src = SEASONAL_PROP_ASSETS[kind];
  const meta = PROP_VISUAL_META[kind];
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- syncs cached browser HTMLImageElement decode status on mount or src change so placeholder clears immediately without flicker
  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoadedSrc(src);
    }
  }, [src]);

  const isLoaded = loadedSrc === src;
  const hasFailed = failedSrc === src;

  return (
    <span
      aria-hidden="true"
      data-pmx-seasonal-prop-artwork={kind}
      data-pmx-seasonal-prop-bursting={bursting ? "1" : "0"}
      className="relative inline-flex select-none items-end justify-center overflow-visible"
      style={{ width: sizePx, height: sizePx }}
    >
      {/* Grounded contact shadow anchoring the pixel sprite naturally into snow/maple/sakura piles */}
      <span
        className="pointer-events-none absolute -bottom-0.5 left-1/2 z-0 -translate-x-1/2 rounded-full blur-xs transition-transform duration-200 group-hover:scale-x-95"
        style={{
          width: Math.round(sizePx * 0.78),
          height: Math.max(6, Math.round(sizePx * 0.13)),
          background: `radial-gradient(ellipse at center, ${meta.shadowColor} 0%, transparent 74%)`,
        }}
      />

      {/* Ambient aura that gently brightens on hover and blooms on click burst */}
      <span
        className="pointer-events-none absolute inset-1 z-0 rounded-full transition-all duration-300 group-hover:scale-110 group-hover:opacity-95"
        style={{
          opacity: bursting ? 1 : 0.56,
          transform: bursting ? "scale(1.22)" : undefined,
          background: `radial-gradient(circle at 50% 56%, ${meta.glowColor} 0%, transparent 72%)`,
        }}
      />

      {/* Lightweight anti-flicker placeholder while 128x128 WebP decodes */}
      {!isLoaded && !hasFailed ? (
        <span
          data-pmx-seasonal-prop-placeholder="1"
          className="pointer-events-none absolute bottom-1.5 left-1/2 z-0 -translate-x-1/2 rounded-full transition-opacity duration-200"
          style={{
            width: Math.round(sizePx * 0.58),
            height: Math.round(sizePx * 0.58),
            background: `radial-gradient(circle at 50% 45%, ${meta.glowColor} 0%, rgba(255,255,255,0.06) 62%, transparent 78%)`,
          }}
        />
      ) : null}

      {/* Hover gentle tremble + inner idle/burst keyframe animation */}
      <span className="relative z-10 flex h-full w-full items-end justify-center transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:-rotate-[2.5deg] group-hover:scale-[1.03]">
        <span
          className={`flex h-full w-full items-end justify-center ${bursting ? meta.burstClass : meta.idleClass}`}
        >
          {!hasFailed ? (
            <img
              ref={imgRef}
              src={src}
              width={sizePx}
              height={sizePx}
              alt=""
              aria-hidden="true"
              draggable={false}
              decoding="async"
              data-pmx-seasonal-prop-img={kind}
              onLoad={() => setLoadedSrc(src)}
              onError={() => setFailedSrc(src)}
              className="h-full w-full object-contain drop-shadow-xs dark:drop-shadow-sm"
            />
          ) : (
            <span
              data-pmx-seasonal-prop-fallback={kind}
              className="inline-flex size-9 items-center justify-center rounded-full border border-border/70 bg-popover/85 text-sm font-semibold text-foreground/90 shadow-xs backdrop-blur-xs"
              style={{ boxShadow: `0 0 12px ${meta.glowColor}` }}
            >
              {meta.glyph}
            </span>
          )}
        </span>
      </span>

      {/* Radiant click-burst light particles ring */}
      {bursting ? (
        <svg
          width={sizePx + 22}
          height={sizePx + 22}
          viewBox="0 0 64 64"
          fill="none"
          aria-hidden="true"
          data-pmx-seasonal-prop-burst="1"
          className="pointer-events-none absolute -inset-[11px] z-20 overflow-visible"
        >
          {BURST_RAYS.map((ray) => (
            <g
              key={`${ray.cx}-${ray.cy}`}
              transform={`translate(${ray.cx} ${ray.cy}) rotate(${ray.rot}) scale(${ray.scale})`}
              opacity={0.94}
            >
              <BurstParticleGlyph shape={meta.burstShape} color={meta.burstColors[ray.colorIdx]} />
            </g>
          ))}
        </svg>
      ) : null}
    </span>
  );
}
