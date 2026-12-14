/**
 * Composer roof-mounted native Seasonal & Festival Easter Egg Stage.
 *
 * - Runs 100% standalone WITHOUT any pet plugin installed (click the roof prop to trigger
 *   rich animations & surprise bubbles; subtle ambient seasonal particles stay <= 16 items
 *   and halt immediately to 0 FPS when `data-pmx-gpu="0"`, `data-pmx-occluded="1"`,
 *   `data-pmx-window-blurred="1"`, hidden tab, or `prefers-reduced-motion`).
 * - Shares the exact same roof coordinate rail as `ComposerMascotRoofStage`, registering its
 *   anchor (`DEFAULT_PROP_ANCHOR_X_RATIO = 0.84`) into `seasonalSceneBridge` so an installed
 *   pet plugin can autonomously trot over and interact with the Christmas tree, lantern,
 *   pumpkin, mooncake, snowman, etc.!
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SeasonalParticleKind, SeasonalSceneSnapshot } from "@prismux/appearance";
import { SeasonalPropArtwork } from "./SeasonalPropArtworks";
import {
  computeSeasonalBuildupLevel,
  getSeasonalBridgeState,
  registerSeasonalRoofProp,
  subscribeSeasonalBridge,
  triggerSeasonalPropInteraction,
} from "./seasonalSceneBridge";

export const DEFAULT_ROOF_PROP_ANCHOR_X_RATIO = 0.84;

function isHostLowPowerOrOccluded(): boolean {
  if (typeof document === "undefined") return true;
  if (document.hidden) return true;
  const root = document.documentElement;
  if (!root) return false;
  if (
    root.getAttribute("data-pmx-gpu") === "0" ||
    root.getAttribute("data-prismux-gpu") === "0" ||
    root.getAttribute("data-pmx-occluded") === "1" ||
    root.getAttribute("data-pmx-window-blurred") === "1" ||
    root.getAttribute("data-pmx-reduced-motion") === "1"
  ) {
    return true;
  }
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return true;
  }
  return false;
}

interface AmbientParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  phase: number;
  color: string;
}

const PARTICLE_PALETTES: Readonly<Record<SeasonalParticleKind, readonly string[]>> = {
  sakura: ["#fbcfe8", "#f9a8d4", "#fdf2f8"],
  fireflies: ["#fef08a", "#7dd3fc", "#fde047"],
  "maple-leaves": ["#ef4444", "#f97316", "#f59e0b", "#eab308"],
  snow: ["#ffffff", "#e0f2fe", "#bae6fd"],
  fireworks: ["#ef4444", "#fbbf24", "#fde047", "#f472b6"],
  "lantern-sparks": ["#fb923c", "#fde047", "#fef3c7"],
  "willow-rain": ["#6ee7b7", "#a7f3d0", "#bae6fd"],
  "river-petals": ["#34d399", "#fbbf24", "#7dd3fc"],
  starlight: ["#c4b5fd", "#f472b6", "#fef08a"],
  osmanthus: ["#fde047", "#fbbf24", "#fef9c3"],
  chrysanthemum: ["#facc15", "#f59e0b", "#fde68a"],
  confetti: ["#facc15", "#38bdf8", "#f472b6", "#34d399"],
  hearts: ["#fb7185", "#f43f5e", "#fda4af"],
  "pastel-sparkles": ["#c084fc", "#6ee7b7", "#fbcfe8", "#fde047"],
  "spooky-bats": ["#f97316", "#a855f7", "#fde047"],
};

function spawnParticle(
  width: number,
  height: number,
  kind: SeasonalParticleKind,
  randomY: boolean,
): AmbientParticle {
  const palette = PARTICLE_PALETTES[kind] ?? PARTICLE_PALETTES.snow;
  const color = palette[Math.floor(Math.random() * palette.length)]!;
  const isRising =
    kind === "fireflies" || kind === "lantern-sparks" || kind === "hearts" || kind === "starlight";
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : isRising ? height + 6 : -6,
    vx: (Math.random() - 0.5) * 0.45,
    vy: isRising ? -(0.22 + Math.random() * 0.35) : 0.32 + Math.random() * 0.55,
    size: kind === "snow" ? 1.8 + Math.random() * 2.2 : 2.4 + Math.random() * 2.4,
    rot: Math.random() * Math.PI * 2,
    vrot: (Math.random() - 0.5) * 0.04,
    phase: Math.random() * Math.PI * 2,
    color,
  };
}

function AmbientSeasonalCanvas({
  kind,
  suspended,
}: {
  readonly kind: SeasonalParticleKind;
  readonly suspended: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || suspended) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const width = 420;
    const height = 84;
    canvas.width = width;
    canvas.height = height;

    const particles: AmbientParticle[] = Array.from({ length: 14 }, () =>
      spawnParticle(width, height, kind, true),
    );
    let rafId = 0;
    let lastTs = 0;

    const tick = (ts: number) => {
      if (isHostLowPowerOrOccluded()) {
        ctx.clearRect(0, 0, width, height);
        return;
      }
      // Cap particle redraw to ~30fps for negligible CPU/GPU overhead
      if (ts - lastTs >= 32) {
        lastTs = ts;
        ctx.clearRect(0, 0, width, height);
        const isRising =
          kind === "fireflies" ||
          kind === "lantern-sparks" ||
          kind === "hearts" ||
          kind === "starlight";

        for (let i = 0; i < particles.length; i += 1) {
          const p = particles[i]!;
          p.phase += 0.05;
          p.x += p.vx + Math.sin(p.phase) * 0.32;
          p.y += p.vy;
          p.rot += p.vrot;

          if (
            (!isRising && p.y > height + 8) ||
            (isRising && p.y < -8) ||
            p.x < -12 ||
            p.x > width + 12
          ) {
            particles[i] = spawnParticle(width, height, kind, false);
            continue;
          }

          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.fillStyle = p.color;
          const pulse = isRising ? 0.45 + 0.5 * Math.abs(Math.sin(p.phase * 1.4)) : 0.78;
          ctx.globalAlpha = pulse;

          if (kind === "hearts") {
            const s = p.size * 0.55;
            ctx.beginPath();
            ctx.moveTo(0, s);
            ctx.bezierCurveTo(-s * 1.5, -s * 0.6, -s * 0.6, -s * 1.8, 0, -s * 0.6);
            ctx.bezierCurveTo(s * 0.6, -s * 1.8, s * 1.5, -s * 0.6, 0, s);
            ctx.fill();
          } else if (
            kind === "sakura" ||
            kind === "maple-leaves" ||
            kind === "osmanthus" ||
            kind === "chrysanthemum"
          ) {
            ctx.beginPath();
            ctx.ellipse(0, 0, p.size, p.size * 0.56, 0, 0, Math.PI * 2);
            ctx.fill();
          } else if (kind === "confetti") {
            ctx.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
          } else {
            ctx.beginPath();
            ctx.arc(0, 0, p.size * 0.68, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, width, height);
    };
  }, [kind, suspended]);

  if (suspended) return null;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 bottom-0 h-[84px] w-full opacity-90"
    />
  );
}

export interface ComposerSeasonalPropStageProps {
  readonly hidden?: boolean;
  readonly hasTopDrawerOverlap?: boolean;
  /** Optional explicit snapshot override for static multi-scene preview rendering. */
  readonly snapshotOverride?: SeasonalSceneSnapshot;
  readonly contextRatioOverride?: number;
  readonly bubbleOverride?: string | null;
  readonly burstingOverride?: boolean;
}

export function ComposerSeasonalPropStage({
  hidden = false,
  hasTopDrawerOverlap = false,
  snapshotOverride,
  contextRatioOverride,
  bubbleOverride,
  burstingOverride = false,
}: ComposerSeasonalPropStageProps) {
  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );
  const [suspended, setSuspended] = useState<boolean>(() => isHostLowPowerOrOccluded());
  const [bursting, setBursting] = useState(false);
  const [bubbleText, setBubbleText] = useState<string | null>(null);
  const bubbleTimerRef = useRef<number | null>(null);
  const burstTimerRef = useRef<number | null>(null);

  const snapshot = snapshotOverride ?? bridge.snapshot;
  const intensity = bridge.config.intensity;
  const shouldRender =
    !hidden && !hasTopDrawerOverlap && snapshot.active && intensity !== "badge-only";

  // Watch host low-power / occlusion attributes so particles immediately hit 0 FPS at idle
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    const sync = () => setSuspended(isHostLowPowerOrOccluded());
    sync();
    const observer = typeof MutationObserver === "function" ? new MutationObserver(sync) : null;
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: [
        "data-pmx-gpu",
        "data-prismux-gpu",
        "data-pmx-occluded",
        "data-pmx-window-blurred",
        "data-pmx-reduced-motion",
      ],
    });
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
    };
  }, []);

  // Register active roof prop into seasonal bridge so pet plugin knows exact coordinates
  useEffect(() => {
    if (snapshotOverride) return;
    if (!shouldRender) {
      registerSeasonalRoofProp(null);
      return;
    }
    registerSeasonalRoofProp({
      propId: `roof:${snapshot.propKind}`,
      propKind: snapshot.propKind,
      anchorXRatio: DEFAULT_ROOF_PROP_ANCHOR_X_RATIO,
      labelZh: snapshot.propNameZh,
      labelEn: snapshot.propNameEn,
    });
    return () => {
      registerSeasonalRoofProp(null);
    };
  }, [shouldRender, snapshot.propKind, snapshot.propNameEn, snapshot.propNameZh, snapshotOverride]);

  // React to both direct user clicks AND pet-plugin triggered interactions
  const lastSeq = bridge.lastInteraction?.seq ?? 0;
  useEffect(() => {
    if (!bridge.lastInteraction || lastSeq === 0 || snapshotOverride) return;
    setBursting(true);
    setBubbleText(bridge.lastInteraction.messageZh);
    if (burstTimerRef.current) window.clearTimeout(burstTimerRef.current);
    if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    burstTimerRef.current = window.setTimeout(() => setBursting(false), 1_500);
    bubbleTimerRef.current = window.setTimeout(() => setBubbleText(null), 4_200);
  }, [bridge.lastInteraction, lastSeq, snapshotOverride]);

  useEffect(() => {
    return () => {
      if (burstTimerRef.current) window.clearTimeout(burstTimerRef.current);
      if (bubbleTimerRef.current) window.clearTimeout(bubbleTimerRef.current);
    };
  }, []);

  if (!shouldRender) return null;

  const isBursting = burstingOverride || bursting;
  const activeBubble = bubbleOverride !== undefined ? bubbleOverride : bubbleText;
  const ratio =
    typeof contextRatioOverride === "number"
      ? Math.max(0, Math.min(1, contextRatioOverride))
      : bridge.contextBuildup.ratio;
  const buildupLevel = computeSeasonalBuildupLevel(ratio);
  const showAmbientParticles = intensity === "full" && !snapshotOverride;

  return (
    <div
      data-pmx-seasonal-roof-stage="1"
      data-pmx-seasonal-prop={snapshot.propKind}
      data-pmx-seasonal-festival={snapshot.festival?.id ?? "none"}
      className="pointer-events-none absolute inset-x-0 bottom-full z-[19] h-[72px] select-none"
    >
      {/* Subtle roof-edge snow/petal frosting strip synced with context ratio */}
      {snapshot.accumulationKind === "winter-snow" && intensity === "full" ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-4 bottom-0 h-[6px] rounded-t-full opacity-80 transition-transform duration-500"
          style={{
            background:
              "linear-gradient(90deg, transparent 0%, rgba(224,242,254,0.75) 14%, rgba(255,255,255,0.92) 48%, rgba(224,242,254,0.85) 84%, transparent 100%)",
            transformOrigin: "bottom center",
            transform: `scaleY(${(0.35 + buildupLevel * 0.75).toFixed(2)})`,
          }}
        />
      ) : null}

      {showAmbientParticles ? (
        <AmbientSeasonalCanvas kind={snapshot.particleKind} suspended={suspended} />
      ) : null}

      {/* Interactive roof prop anchored on the right side of the composer roof */}
      <div
        className="pointer-events-auto absolute bottom-0 -translate-x-1/2"
        style={{ left: `${(DEFAULT_ROOF_PROP_ANCHOR_X_RATIO * 100).toFixed(1)}%` }}
      >
        {activeBubble ? (
          <div
            role="status"
            data-pmx-seasonal-bubble="1"
            className="pointer-events-none absolute right-0 bottom-full z-30 mb-1.5 max-w-[240px] whitespace-normal rounded-xl border border-border/80 bg-popover/95 px-2.5 py-1.5 text-[11px] leading-snug font-medium text-popover-foreground shadow-lg backdrop-blur-md"
          >
            {activeBubble}
          </div>
        ) : null}

        <button
          type="button"
          data-pmx-seasonal-prop-button={snapshot.propKind}
          title={`${snapshot.propNameZh} · ${snapshot.propHintZh}`}
          aria-label={`${snapshot.propNameZh}：${snapshot.propHintZh}`}
          onClick={() =>
            triggerSeasonalPropInteraction({
              propId: `roof:${snapshot.propKind}`,
              actor: "user",
              action: "click",
            })
          }
          className="group relative flex cursor-pointer items-end justify-center rounded-lg bg-transparent p-0.5 transition-transform duration-150 hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <SeasonalPropArtwork kind={snapshot.propKind} bursting={isBursting} sizePx={56} />
        </button>
      </div>
    </div>
  );
}
