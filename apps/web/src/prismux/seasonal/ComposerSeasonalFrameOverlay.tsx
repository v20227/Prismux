/**
 * Composer Seasonal Frame & 1:1 HiDPI Context-Linked Roof Buildup Overlay.
 * Renders non-obstructive corner WebP artworks + Canvas2D organic buildup & compaction physics burst.
 */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FestivalId, SeasonalAccumulationKind } from "@prismux/appearance";
import { observeResize } from "~/lib/observeResize";
import { SEASONAL_FRAME_ASSETS, type SeasonalFrameAssetId } from "./seasonalAssetManifest";
import {
  SeasonalHeightfield,
  computeSculptedBotanicalProfile,
  computeSculptedWinterProfile,
  renderPhysicsMaplePile,
  renderPhysicsSakuraPile,
  renderPhysicsSnowRidge,
  renderProceduralRimGlassEffect,
  subscribeRoofParticleLanding,
} from "./seasonalPhysicsEngine";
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

export const ROOF_CANVAS_HEIGHT_PX = 46;
export const ROOF_BASELINE_Y = 30;
const COMPACTION_BURST_DURATION_MS = 1_150;
const COMPACTION_SETTLE_DURATION_MS = 520;

const AUTUMN_LEAF_PALETTE = ["#dc2626", "#ea580c", "#f59e0b", "#b91c1c", "#eab308"] as const;
const SAKURA_PETAL_PALETTE = ["#fff1f2", "#fbcfe8", "#f9a8d4", "#f472b6"] as const;
const QINGMING_WILLOW_PALETTE = ["#6ee7b7", "#34d399", "#a7f3d0", "#10b981"] as const;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function isHostLowPowerOrReducedMotion(): boolean {
  if (typeof document === "undefined") return true;
  if (document.hidden) return true;
  const root = document.documentElement;
  if (
    root?.getAttribute("data-pmx-gpu") === "0" ||
    root?.getAttribute("data-prismux-gpu") === "0" ||
    root?.getAttribute("data-pmx-occluded") === "1" ||
    root?.getAttribute("data-pmx-window-blurred") === "1" ||
    root?.getAttribute("data-pmx-reduced-motion") === "1"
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

function isDocumentDarkTheme(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.classList.contains("dark");
}

/**
 * Computes organic winter snow height in CSS px along normalized horizontal coordinate `xNorm` in [0..1].
 *
 * - For `ratio <= 0.20`: ONLY left (`0..0.24`) and right (`0.76..1.0`) fluffy corner snow pillows
 *   form; the middle span (`0.24..0.76`) is strictly `0` (never a flat full-width white strip).
 * - For `ratio > 0.20`: multi-octave fBm drifts bridge organically into sculpted powder snow ridges.
 */
export function computeWinterSnowEnvelope(xNorm: number, ratio: number): number {
  return computeSculptedWinterProfile(xNorm, ratio);
}

/**
 * Computes natural organic botanical pile height (for autumn maple leaves & spring sakura drifts).
 * Keeps 0..20% light and corner-focused, building lush non-repeating clusters across 20..100%.
 */
export function computeBotanicalPileEnvelope(xNorm: number, ratio: number): number {
  return computeSculptedBotanicalProfile(xNorm, ratio);
}

function deterministicHash(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function drawMapleLeafGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  rot: number,
  fill: string,
  isGinkgo: boolean,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;

  if (isGinkgo) {
    // Golden fan-shaped ginkgo leaf with delicate notch
    ctx.beginPath();
    ctx.moveTo(0, 5.5);
    ctx.quadraticCurveTo(-7.2, 0.5, -6.2, -5.2);
    ctx.quadraticCurveTo(-2.4, -7.2, -0.4, -4.4);
    ctx.lineTo(0, -2.5);
    ctx.lineTo(0.4, -4.4);
    ctx.quadraticCurveTo(2.4, -7.2, 6.2, -5.2);
    ctx.quadraticCurveTo(7.2, 0.5, 0, 5.5);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = "rgba(120, 53, 15, 0.42)";
    ctx.lineWidth = 0.6;
    ctx.stroke();
  } else {
    // 5-lobe serrated autumn maple leaf
    ctx.beginPath();
    ctx.moveTo(0, -8.4);
    ctx.lineTo(1.7, -3.8);
    ctx.lineTo(6.6, -5.4);
    ctx.lineTo(4.3, -1.0);
    ctx.lineTo(8.2, 1.4);
    ctx.lineTo(3.0, 2.5);
    ctx.lineTo(3.6, 5.8);
    ctx.lineTo(0, 3.8);
    ctx.lineTo(-3.6, 5.8);
    ctx.lineTo(-3.0, 2.5);
    ctx.lineTo(-8.2, 1.4);
    ctx.lineTo(-4.3, -1.0);
    ctx.lineTo(-6.6, -5.4);
    ctx.lineTo(-1.7, -3.8);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = "rgba(124, 45, 18, 0.42)";
    ctx.lineWidth = 0.55;
    ctx.stroke();

    // Central vein + stem
    ctx.strokeStyle = "rgba(254, 243, 199, 0.52)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(0, 3.6);
    ctx.lineTo(0, -6.4);
    ctx.moveTo(0, 0.8);
    ctx.lineTo(5.2, -2.6);
    ctx.moveTo(0, 0.8);
    ctx.lineTo(-5.2, -2.6);
    ctx.stroke();
  }

  ctx.restore();
}

function drawSakuraPetalGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  rot: number,
  fill: string,
  alpha: number,
  isDark: boolean,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;

  ctx.beginPath();
  ctx.moveTo(0, 5.2);
  ctx.bezierCurveTo(4.6, 3.1, 5.2, -2.4, 2.2, -5.6);
  ctx.lineTo(0, -3.5);
  ctx.lineTo(-2.2, -5.6);
  ctx.bezierCurveTo(-5.2, -2.4, -4.6, 3.1, 0, 5.2);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = isDark ? "rgba(255, 241, 242, 0.36)" : "rgba(219, 39, 119, 0.24)";
  ctx.lineWidth = 0.5;
  ctx.stroke();
  ctx.restore();
}

function drawWillowLeafGlyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  rot: number,
  fill: string,
  alpha: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.moveTo(0, -6.5);
  ctx.quadraticCurveTo(2.4, 0, 0, 6.5);
  ctx.quadraticCurveTo(-2.4, 0, 0, -6.5);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function drawSummerDewRoofBuildup(
  ctx: CanvasRenderingContext2D,
  width: number,
  ratio: number,
  isDark: boolean,
): void {
  // Realistic 3D glass condensation beads along the top composer rim + hovering summer fireflies
  const beadCount = Math.min(28, Math.max(6, Math.round(7 + ratio * 19)));
  for (let i = 0; i < beadCount; i += 1) {
    const xNorm = 0.04 + deterministicHash(i * 27.3 + 1.7) * 0.92;
    if (ratio <= 0.2 && xNorm > 0.28 && xNorm < 0.72) continue;

    const bx = xNorm * width;
    const rx = 2.6 + deterministicHash(i * 13.9) * 3.1 + ratio * 0.9;
    const ry = rx * (0.64 + deterministicHash(i * 5.7) * 0.14);
    const by = ROOF_BASELINE_Y - ry * 0.62;

    // Grounded refracted contact shadow
    ctx.save();
    ctx.fillStyle = isDark ? "rgba(8, 47, 73, 0.46)" : "rgba(14, 116, 144, 0.24)";
    ctx.beginPath();
    ctx.ellipse(bx, ROOF_BASELINE_Y + 0.8, rx * 0.95, 1.4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Clear spherical glass droplet body
    const dropGrad = ctx.createRadialGradient(
      bx - rx * 0.28,
      by - ry * 0.34,
      0.4,
      bx,
      by,
      rx * 1.05,
    );
    dropGrad.addColorStop(0, "rgba(255, 255, 255, 0.86)");
    dropGrad.addColorStop(0.38, isDark ? "rgba(186, 230, 253, 0.44)" : "rgba(125, 211, 252, 0.46)");
    dropGrad.addColorStop(0.84, isDark ? "rgba(56, 189, 248, 0.36)" : "rgba(14, 165, 233, 0.32)");
    dropGrad.addColorStop(1, isDark ? "rgba(224, 242, 254, 0.72)" : "rgba(2, 132, 199, 0.44)");

    ctx.fillStyle = dropGrad;
    ctx.beginPath();
    ctx.ellipse(bx, by, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();

    // Bottom bright caustic refraction rim
    ctx.strokeStyle = isDark ? "rgba(224, 242, 254, 0.72)" : "rgba(255, 255, 255, 0.88)";
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.ellipse(bx, by + ry * 0.16, rx * 0.68, ry * 0.56, 0, 0.2, Math.PI - 0.2);
    ctx.stroke();

    // Sharp top-left specular pinpoint
    ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
    ctx.beginPath();
    ctx.ellipse(bx - rx * 0.32, by - ry * 0.32, rx * 0.22, ry * 0.18, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Soft glowing firefly orbs hovering slightly above the eaves
  const fireflyCount = Math.min(9, Math.max(3, Math.round(3 + ratio * 6)));
  for (let i = 0; i < fireflyCount; i += 1) {
    const xNorm = 0.08 + deterministicHash(i * 41.9 + 7.2) * 0.84;
    const fx = xNorm * width;
    const fy = ROOF_BASELINE_Y - 5 - deterministicHash(i * 19.1) * (9 + ratio * 6);
    const isAqua = i % 3 === 1;
    const glowR = 5.5 + deterministicHash(i * 9.3) * 3.5;

    ctx.save();
    const glow = ctx.createRadialGradient(fx, fy, 0.5, fx, fy, glowR);
    glow.addColorStop(0, "#ffffff");
    glow.addColorStop(0.3, isAqua ? "rgba(125, 211, 252, 0.82)" : "rgba(254, 240, 138, 0.88)");
    glow.addColorStop(1, isAqua ? "rgba(56, 189, 248, 0)" : "rgba(253, 224, 71, 0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(fx, fy, glowR, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

interface CompactionBurstParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vrot: number;
  size: number;
  gravity: number;
  drag: number;
  swayAmp: number;
  flutterPhase: number;
  life: number;
  maxLife: number;
  color: string;
  variant: number;
}

function spawnCompactionBurstParticles(
  width: number,
  kind: SeasonalAccumulationKind,
  festivalId: FestivalId | null,
  dropDelta: number,
): CompactionBurstParticle[] {
  const intensity = Math.max(0.45, Math.min(1, dropDelta * 1.45));
  const count = Math.round(18 + intensity * 16);
  const particles: CompactionBurstParticle[] = [];

  for (let i = 0; i < count; i += 1) {
    const xNorm = 0.05 + Math.random() * 0.9;
    const x = xNorm * width;
    const y = ROOF_BASELINE_Y - 2 - Math.random() * 10;
    const spreadVx = (Math.random() - 0.5) * (kind === "autumn-leaves" ? 3.2 : 2.6);

    if (kind === "winter-snow") {
      particles.push({
        x,
        y,
        vx: spreadVx,
        vy: -(1.4 + Math.random() * 2.5),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.16,
        size: 2.2 + Math.random() * 3.4,
        gravity: 0.125,
        drag: 0.985,
        swayAmp: 0.12,
        flutterPhase: Math.random() * Math.PI * 2,
        life: 0,
        maxLife: 780 + Math.random() * 340,
        color: i % 3 === 0 ? "#e0f2fe" : "#ffffff",
        variant: i % 2,
      });
    } else if (kind === "autumn-leaves") {
      particles.push({
        x,
        y,
        vx: spreadVx,
        vy: -(1.5 + Math.random() * 2.2),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.14,
        size: 0.68 + Math.random() * 0.42,
        gravity: 0.048,
        drag: 0.975,
        swayAmp: 0.65,
        flutterPhase: Math.random() * Math.PI * 2,
        life: 0,
        maxLife: 880 + Math.random() * 260,
        color: AUTUMN_LEAF_PALETTE[i % AUTUMN_LEAF_PALETTE.length] ?? "#ea580c",
        variant: i % 4 === 2 ? 1 : 0,
      });
    } else if (kind === "sakura-petals") {
      const palette = festivalId === "qingming" ? QINGMING_WILLOW_PALETTE : SAKURA_PETAL_PALETTE;
      particles.push({
        x,
        y,
        vx: spreadVx * 0.9,
        vy: -(1.3 + Math.random() * 2.0),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 0.14,
        size: 0.72 + Math.random() * 0.4,
        gravity: 0.044,
        drag: 0.976,
        swayAmp: 0.58,
        flutterPhase: Math.random() * Math.PI * 2,
        life: 0,
        maxLife: 860 + Math.random() * 260,
        color: palette[i % palette.length] ?? "#fbcfe8",
        variant: festivalId === "qingming" ? 1 : 0,
      });
    } else {
      const isFirefly = i % 3 === 0;
      particles.push({
        x,
        y,
        vx: spreadVx * (isFirefly ? 0.85 : 1.15),
        vy: isFirefly ? -(1.2 + Math.random() * 1.8) : -(1.6 + Math.random() * 2.1),
        rot: 0,
        vrot: 0,
        size: isFirefly ? 4.2 + Math.random() * 2.4 : 1.8 + Math.random() * 1.6,
        gravity: isFirefly ? -0.015 : 0.15,
        drag: 0.98,
        swayAmp: isFirefly ? 0.45 : 0,
        flutterPhase: Math.random() * Math.PI * 2,
        life: 0,
        maxLife: 760 + Math.random() * 340,
        color: isFirefly ? "#fef08a" : "#7dd3fc",
        variant: isFirefly ? 1 : 0,
      });
    }
  }
  return particles;
}

function drawCompactionBurstParticles(
  ctx: CanvasRenderingContext2D,
  kind: SeasonalAccumulationKind,
  particles: readonly CompactionBurstParticle[],
  isDark: boolean,
): void {
  for (const p of particles) {
    const progress = p.life / Math.max(1, p.maxLife);
    if (progress >= 1) continue;
    const alpha = Math.max(0, 1 - Math.pow(progress, 1.55));

    if (kind === "winter-snow") {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = alpha * 0.94;
      if (p.variant === 0) {
        // Fluffy flying snow clump
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.7, 0, Math.PI * 2);
        ctx.arc(p.size * 0.35, -p.size * 0.18, p.size * 0.45, 0, Math.PI * 2);
        ctx.fill();
        if (!isDark) {
          ctx.strokeStyle = "rgba(125, 211, 252, 0.55)";
          ctx.lineWidth = 0.65;
          ctx.stroke();
        }
      } else {
        // Tiny sparkling ice shard diamond
        ctx.fillStyle = isDark ? "#e0f2fe" : "#38bdf8";
        ctx.beginPath();
        ctx.moveTo(0, -p.size);
        ctx.lineTo(p.size * 0.55, 0);
        ctx.lineTo(0, p.size);
        ctx.lineTo(-p.size * 0.55, 0);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    } else if (kind === "autumn-leaves") {
      const flutterScale = 0.45 + 0.55 * Math.abs(Math.cos(p.flutterPhase));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(flutterScale, 1);
      drawMapleLeafGlyph(ctx, 0, 0, p.size, p.rot, p.color, p.variant === 1, alpha * 0.94);
      ctx.restore();
    } else if (kind === "sakura-petals") {
      const flutterScale = 0.5 + 0.5 * Math.abs(Math.cos(p.flutterPhase));
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.scale(flutterScale, 1);
      if (p.variant === 1) {
        drawWillowLeafGlyph(ctx, 0, 0, p.size, p.rot, p.color, alpha * 0.88);
      } else {
        drawSakuraPetalGlyph(ctx, 0, 0, p.size, p.rot, p.color, alpha * 0.92, isDark);
      }
      ctx.restore();
    } else {
      ctx.save();
      ctx.globalAlpha = alpha;
      if (p.variant === 1) {
        const g = ctx.createRadialGradient(p.x, p.y, 0.4, p.x, p.y, p.size);
        g.addColorStop(0, "#ffffff");
        g.addColorStop(0.35, p.color);
        g.addColorStop(1, "rgba(254, 240, 138, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = isDark ? "rgba(186, 230, 253, 0.85)" : "rgba(56, 189, 248, 0.78)";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}

interface RoofCanvasMountOptions {
  readonly canvas: HTMLCanvasElement;
  readonly kind: SeasonalAccumulationKind;
  readonly festivalId: FestivalId | null;
  readonly ratio: number;
  readonly startRatio: number;
  readonly lastDropDelta: number;
  readonly shouldPlayBurst: boolean;
}

function mountRoofCanvasController({
  canvas,
  kind,
  festivalId,
  ratio,
  startRatio,
  lastDropDelta,
  shouldPlayBurst,
}: RoofCanvasMountOptions): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  let cssWidth = Math.max(180, Math.round(canvas.getBoundingClientRect().width || 560));
  let dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  let isDark = isDocumentDarkTheme();
  let rafId = 0;
  let pendingDepositTimer = 0;

  // Live 1D cellular heightfield with angle-of-repose relaxation & real-time particle deposition
  const heightfield = new SeasonalHeightfield(180, kind === "winter-snow" ? 3.2 : 3.8);

  const syncBaseProfile = (renderRatio: number) => {
    if (kind === "winter-snow") {
      heightfield.setBaseProfile((xNorm) => computeSculptedWinterProfile(xNorm, renderRatio));
    } else if (kind === "autumn-leaves" || kind === "sakura-petals") {
      heightfield.setBaseProfile((xNorm) => computeSculptedBotanicalProfile(xNorm, renderRatio));
    }
  };

  const applyCanvasSize = (nextWidth: number) => {
    cssWidth = Math.max(180, Math.round(nextWidth));
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const targetW = Math.round(cssWidth * dpr);
    const targetH = Math.round(ROOF_CANVAS_HEIGHT_PX * dpr);
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const drawScene = (
    renderRatio: number,
    burstParticles: readonly CompactionBurstParticle[] | null,
  ) => {
    ctx.clearRect(0, 0, cssWidth, ROOF_CANVAS_HEIGHT_PX);
    syncBaseProfile(renderRatio);

    if (kind === "winter-snow") {
      renderPhysicsSnowRidge(ctx, cssWidth, ROOF_BASELINE_Y, heightfield, renderRatio, isDark);
    } else if (kind === "autumn-leaves") {
      renderPhysicsMaplePile(ctx, cssWidth, ROOF_BASELINE_Y, heightfield, renderRatio, isDark);
    } else if (kind === "sakura-petals") {
      renderPhysicsSakuraPile(
        ctx,
        cssWidth,
        ROOF_BASELINE_Y,
        heightfield,
        renderRatio,
        festivalId,
        isDark,
      );
    } else {
      drawSummerDewRoofBuildup(ctx, cssWidth, renderRatio, isDark);
    }

    if (burstParticles && burstParticles.length > 0) {
      drawCompactionBurstParticles(ctx, kind, burstParticles, isDark);
    }
  };

  applyCanvasSize(cssWidth);

  let activeParticles: CompactionBurstParticle[] | null = null;
  if (shouldPlayBurst) {
    heightfield.clearDeposits();
    const effectiveStart = Math.max(startRatio, Math.min(1, ratio + Math.max(0.24, lastDropDelta)));
    activeParticles = spawnCompactionBurstParticles(
      cssWidth,
      kind,
      festivalId,
      Math.max(lastDropDelta, effectiveStart - ratio),
    );
    const startTs = performance.now();
    let prevTs = startTs;

    const tickBurst = (now: number) => {
      if (isHostLowPowerOrReducedMotion()) {
        rafId = 0;
        activeParticles = null;
        drawScene(ratio, null);
        return;
      }
      const elapsed = now - startTs;
      const dtMs = Math.min(48, Math.max(8, now - prevTs));
      const dtFactor = dtMs / 16.67;
      prevTs = now;

      const settleT = Math.min(1, elapsed / COMPACTION_SETTLE_DURATION_MS);
      const easedSettle = 1 - Math.pow(1 - settleT, 3);
      const currentRatio = effectiveStart + (ratio - effectiveStart) * easedSettle;

      let alive = 0;
      if (activeParticles) {
        for (const p of activeParticles) {
          p.life += dtMs;
          if (p.life < p.maxLife) {
            alive += 1;
            p.flutterPhase += 0.14 * dtFactor;
            p.vx *= Math.pow(p.drag, dtFactor);
            p.vy += p.gravity * dtFactor;
            p.x += (p.vx + Math.sin(p.flutterPhase) * p.swayAmp) * dtFactor;
            p.y += p.vy * dtFactor;
            p.rot += p.vrot * dtFactor;
          }
        }
      }

      drawScene(currentRatio, activeParticles);

      if (elapsed < COMPACTION_BURST_DURATION_MS && alive > 0) {
        rafId = window.requestAnimationFrame(tickBurst);
      } else {
        rafId = 0;
        activeParticles = null;
        drawScene(ratio, null);
      }
    };

    rafId = window.requestAnimationFrame(tickBurst);
  } else {
    drawScene(ratio, null);
  }

  // Subscribe to real-time falling particle landings from ambient snow/maple/sakura stage
  const unsubscribeLanding = subscribeRoofParticleLanding((evt) => {
    if (evt.kind !== kind || rafId !== 0 || isHostLowPowerOrReducedMotion()) return;
    // Keep 0%..20% center span strictly clear — only deposit onto active corner pillows
    if (ratio <= 0.2 && evt.xNorm > 0.22 && evt.xNorm < 0.78) return;
    heightfield.deposit(evt.xNorm, evt.weight, 2);
    if (pendingDepositTimer === 0) {
      pendingDepositTimer = window.setTimeout(() => {
        pendingDepositTimer = 0;
        if (rafId === 0) {
          drawScene(ratio, null);
        }
      }, 160);
    }
  });

  const unobserveResize = observeResize(canvas, (entries) => {
    const entry = entries[0];
    if (!entry) return;
    const measuredW = entry.contentRect.width;
    if (measuredW > 20 && Math.abs(measuredW - cssWidth) >= 1) {
      applyCanvasSize(measuredW);
      if (rafId === 0) {
        drawScene(ratio, null);
      }
    }
  });

  const themeObserver =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          const nextDark = isDocumentDarkTheme();
          if (nextDark !== isDark) {
            isDark = nextDark;
            if (rafId === 0) {
              drawScene(ratio, null);
            }
          }
        })
      : null;
  themeObserver?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });

  return () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    if (pendingDepositTimer) window.clearTimeout(pendingDepositTimer);
    unsubscribeLanding();
    unobserveResize();
    themeObserver?.disconnect();
  };
}

function ComposerSeasonalRoofCanvas({
  kind,
  festivalId,
  ratio,
  compactionSeq,
  lastDropDelta,
  compactionPulseOverride,
}: {
  readonly kind: SeasonalAccumulationKind;
  readonly festivalId: FestivalId | null;
  readonly ratio: number;
  readonly compactionSeq: number;
  readonly lastDropDelta: number;
  readonly compactionPulseOverride: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevRatioRef = useRef<number>(ratio);
  const lastBurstKeyRef = useRef<string>(`${compactionSeq}:${compactionPulseOverride ? 1 : 0}`);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- drives 1:1 HiDPI Canvas2D roof pileup rendering, ResizeObserver sizing, WebP pile texture decode redraw, and transient compaction physics burst loop (0 FPS when idle)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const burstKey = `${compactionSeq}:${compactionPulseOverride ? 1 : 0}`;
    const shouldPlayBurst =
      burstKey !== lastBurstKeyRef.current &&
      (compactionSeq > 0 || compactionPulseOverride) &&
      !isHostLowPowerOrReducedMotion();
    lastBurstKeyRef.current = burstKey;

    const startRatio = prevRatioRef.current;
    prevRatioRef.current = ratio;

    return mountRoofCanvasController({
      canvas,
      kind,
      festivalId,
      ratio,
      startRatio,
      lastDropDelta,
      shouldPlayBurst,
    });
  }, [compactionPulseOverride, compactionSeq, festivalId, kind, lastDropDelta, ratio]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-pmx-composer-roof-hidpi="1"
      data-pmx-composer-roof-kind={kind}
      className="pointer-events-none block h-[46px] w-full"
    />
  );
}

function mountRimGlassCanvasController(
  canvas: HTMLCanvasElement,
  kind: SeasonalAccumulationKind,
  festivalId: FestivalId | null,
  ratio: number,
): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  let cssW = Math.max(180, Math.round(canvas.getBoundingClientRect().width || 560));
  let cssH = Math.max(48, Math.round(canvas.getBoundingClientRect().height || 88));
  let isDark = isDocumentDarkTheme();

  const paint = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const tw = Math.round(cssW * dpr);
    const th = Math.round(cssH * dpr);
    if (canvas.width !== tw) canvas.width = tw;
    if (canvas.height !== th) canvas.height = th;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderProceduralRimGlassEffect(ctx, cssW, cssH, kind, festivalId, ratio, isDark);
  };

  paint();
  const unobserve = observeResize(canvas, (entries) => {
    const rect = entries[0]?.contentRect;
    if (!rect) return;
    if (
      rect.width > 20 &&
      rect.height > 20 &&
      (Math.abs(rect.width - cssW) >= 1 || Math.abs(rect.height - cssH) >= 1)
    ) {
      cssW = Math.round(rect.width);
      cssH = Math.round(rect.height);
      paint();
    }
  });
  const themeObs =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          const nextDark = isDocumentDarkTheme();
          if (nextDark !== isDark) {
            isDark = nextDark;
            paint();
          }
        })
      : null;
  themeObs?.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => {
    unobserve();
    themeObs?.disconnect();
  };
}

function ComposerRimGlassCanvas({
  kind,
  festivalId,
  ratio,
}: {
  readonly kind: SeasonalAccumulationKind;
  readonly festivalId: FestivalId | null;
  readonly ratio: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- mounts 1:1 HiDPI procedural crystalline glass rim controller synchronized with ResizeObserver & theme changes (0 FPS idle)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return mountRimGlassCanvasController(canvas, kind, festivalId, ratio);
  }, [festivalId, kind, ratio]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-pmx-composer-rim-glass="1"
      data-pmx-composer-rim-kind={kind}
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}

function FrameCornerTexture({
  assetId,
  corner,
  widthPx,
  heightPx,
  opacity,
  scale,
  mirror180 = false,
  filterCss,
}: {
  readonly assetId: SeasonalFrameAssetId;
  readonly corner: "top-right" | "bottom-left";
  readonly widthPx: number;
  readonly heightPx: number;
  readonly opacity: number;
  readonly scale: number;
  readonly mirror180?: boolean;
  readonly filterCss?: string;
}) {
  const src = SEASONAL_FRAME_ASSETS[assetId];
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (failedSrc === src) return null;

  const isTopRight = corner === "top-right";
  const transformParts = [`scale(${scale.toFixed(3)})`];
  if (mirror180) transformParts.push("rotate(180deg)");

  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      decoding="async"
      width={widthPx}
      height={heightPx}
      data-pmx-frame-asset={assetId}
      data-pmx-frame-corner={corner}
      onError={() => setFailedSrc(src)}
      style={{
        position: "absolute",
        ...(isTopRight ? { top: 0, right: 0 } : { bottom: 0, left: 0 }),
        width: widthPx,
        height: heightPx,
        objectFit: "contain",
        objectPosition: isTopRight ? "top right" : "bottom left",
        opacity,
        transformOrigin: isTopRight ? "top right" : "bottom left",
        transform: transformParts.join(" "),
        transition: "opacity 480ms ease, transform 520ms cubic-bezier(0.22, 1, 0.36, 1)",
        ...(filterCss ? { filter: filterCss } : {}),
      }}
    />
  );
}

export function ComposerSeasonalFrameOverlay(props: ComposerSeasonalFrameOverlayProps) {
  const { hideRoofBuildup = false, contextRatioOverride, compactionPulseOverride = false } = props;
  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );
  const [dismissedCompactionSeq, setDismissedCompactionSeq] = useState(0);

  const compactionSeq = bridge.contextBuildup.compactionSeq;
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- manages transient 1.15s shake-off auto-dismiss timer triggered by external context compaction sequence bumps
  useEffect(() => {
    if (compactionSeq === 0) return;
    const timer = window.setTimeout(
      () => setDismissedCompactionSeq(compactionSeq),
      COMPACTION_BURST_DURATION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [compactionSeq]);

  const { config, snapshot } = bridge;
  if (!snapshot.active || config.intensity === "badge-only") {
    return null;
  }

  const ratio =
    typeof contextRatioOverride === "number"
      ? clamp01(contextRatioOverride)
      : bridge.contextBuildup.ratio;
  const level = computeSeasonalBuildupLevel(ratio);
  const isShaking =
    compactionPulseOverride || (compactionSeq > 0 && dismissedCompactionSeq !== compactionSeq);
  const kind = snapshot.accumulationKind;
  const festivalId = snapshot.festival?.id ?? null;

  // Smooth corner frost/botanical expansion scaled by live context fill ratio
  const cornerOpacity = Number((0.28 + level * 0.56).toFixed(3));
  const cornerScale = Number((0.76 + level * 0.32).toFixed(3));

  return (
    <>
      {/* Layer A: 1:1 HiDPI Canvas2D top-edge seasonal buildup + physics compaction burst */}
      {!hideRoofBuildup ? (
        <div
          aria-hidden="true"
          data-pmx-composer-seasonal-roof={kind}
          data-pmx-composer-seasonal-level={level.toFixed(2)}
          data-pmx-composer-seasonal-compacting={isShaking ? "1" : "0"}
          className={`pointer-events-none absolute inset-x-[10px] -top-[30px] z-20 h-[46px] overflow-visible select-none ${isShaking ? "pmx-sbuildup-shake" : ""}`}
        >
          <ComposerSeasonalRoofCanvas
            kind={kind}
            festivalId={festivalId}
            ratio={ratio}
            compactionSeq={compactionSeq}
            lastDropDelta={bridge.contextBuildup.lastDropDelta}
            compactionPulseOverride={compactionPulseOverride}
          />
        </div>
      ) : null}

      {/* Layer B: Inner rounded-frame HiDPI procedural crystalline frost + complementary corner inlays */}
      <div
        aria-hidden="true"
        data-pmx-composer-seasonal-frame={kind}
        data-pmx-composer-seasonal-festival={festivalId ?? ""}
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[inherit] select-none"
      >
        <ComposerRimGlassCanvas kind={kind} festivalId={festivalId} ratio={ratio} />
        {kind === "winter-snow" ? (
          <>
            {/* Icy crystalline radial corner mist creeping inward as context grows */}
            <div
              className="absolute inset-0 rounded-[inherit] transition-opacity duration-500"
              style={{
                opacity: Number((cornerOpacity * 0.72).toFixed(3)),
                background:
                  "radial-gradient(156px 96px at 100% 6%, rgba(186,230,253,0.22), rgba(125,211,252,0.06) 54%, transparent 78%), radial-gradient(132px 88px at 0% 96%, rgba(186,230,253,0.18), rgba(125,211,252,0.05) 52%, transparent 78%)",
                boxShadow:
                  "inset 0 1px 0 rgba(224,242,254,0.34), inset -1px 0 0 rgba(186,230,253,0.24), inset 1px 0 0 rgba(186,230,253,0.16)",
              }}
            />
            {/* Subtle frost texture complement blended seamlessly beneath procedural ice needles */}
            <FrameCornerTexture
              assetId="winter-frost-tr"
              corner="top-right"
              widthPx={156}
              heightPx={110}
              opacity={Number(Math.min(0.48, cornerOpacity * 0.56).toFixed(3))}
              scale={cornerScale}
            />
            <FrameCornerTexture
              assetId="winter-frost-bl"
              corner="bottom-left"
              widthPx={132}
              heightPx={93}
              opacity={Number(Math.min(0.42, cornerOpacity * 0.48).toFixed(3))}
              scale={cornerScale}
            />
            {festivalId === "christmas" ? (
              <div
                className="pointer-events-none absolute top-0 right-0 h-16 w-24"
                style={{ opacity: Math.min(0.9, cornerOpacity + 0.1) }}
              >
                <span
                  className="absolute top-3 right-6 size-1 rounded-full"
                  style={{ backgroundColor: "#fde047", boxShadow: "0 0 6px #fde047" }}
                />
                <span
                  className="absolute top-8 right-3 size-1 rounded-full"
                  style={{ backgroundColor: "#ef4444", boxShadow: "0 0 6px #ef4444" }}
                />
                <span
                  className="absolute top-11 right-8 size-1 rounded-full"
                  style={{ backgroundColor: "#22c55e", boxShadow: "0 0 6px #22c55e" }}
                />
              </div>
            ) : null}
          </>
        ) : null}

        {kind === "autumn-leaves" ? (
          <>
            <div
              className="absolute inset-0 rounded-[inherit] transition-opacity duration-500"
              style={{
                opacity: cornerOpacity,
                background:
                  "radial-gradient(156px 96px at 100% 8%, rgba(249,115,22,0.16), rgba(245,158,11,0.06) 56%, transparent 80%), radial-gradient(132px 86px at 0% 94%, rgba(239,68,68,0.13), transparent 76%)",
                boxShadow:
                  "inset 0 1px 0 rgba(251,146,60,0.26), inset -1px 0 0 rgba(245,158,11,0.16)",
              }}
            />
            <FrameCornerTexture
              assetId="autumn-maple-corner-tr"
              corner="top-right"
              widthPx={172}
              heightPx={121}
              opacity={Math.min(0.88, cornerOpacity + 0.04)}
              scale={cornerScale}
              filterCss="drop-shadow(0 2px 4px rgba(124, 45, 18, 0.22))"
            />
            <FrameCornerTexture
              assetId="autumn-maple-corner-bl"
              corner="bottom-left"
              widthPx={146}
              heightPx={103}
              opacity={Number((cornerOpacity * 0.82).toFixed(3))}
              scale={cornerScale}
              filterCss="drop-shadow(0 1px 3px rgba(124, 45, 18, 0.18))"
            />
          </>
        ) : null}

        {kind === "sakura-petals" ? (
          <>
            <div
              className="absolute inset-0 rounded-[inherit] transition-opacity duration-500"
              style={{
                opacity: cornerOpacity,
                background:
                  festivalId === "qingming"
                    ? "radial-gradient(148px 90px at 100% 8%, rgba(52,211,153,0.14), transparent 76%), radial-gradient(118px 74px at 0% 94%, rgba(110,231,183,0.1), transparent 74%)"
                    : "radial-gradient(152px 92px at 100% 8%, rgba(249,168,212,0.18), transparent 76%), radial-gradient(124px 78px at 0% 94%, rgba(251,207,232,0.13), transparent 74%)",
                boxShadow:
                  festivalId === "qingming"
                    ? "inset 0 1px 0 rgba(110,231,183,0.22)"
                    : "inset 0 1px 0 rgba(249,168,212,0.26)",
              }}
            />
            {festivalId === "qingming" ? (
              <FrameCornerTexture
                assetId="spring-qingming-willow-tr"
                corner="top-right"
                widthPx={166}
                heightPx={117}
                opacity={Math.min(0.84, cornerOpacity + 0.04)}
                scale={cornerScale}
                filterCss="drop-shadow(0 1px 3px rgba(6, 95, 70, 0.18))"
              />
            ) : (
              <>
                <FrameCornerTexture
                  assetId="spring-sakura-corner-tr"
                  corner="top-right"
                  widthPx={170}
                  heightPx={120}
                  opacity={Math.min(0.86, cornerOpacity + 0.04)}
                  scale={cornerScale}
                  filterCss="drop-shadow(0 1px 3px rgba(190, 24, 93, 0.16))"
                />
                <FrameCornerTexture
                  assetId="spring-sakura-corner-tr"
                  corner="bottom-left"
                  widthPx={120}
                  heightPx={84}
                  opacity={Number((cornerOpacity * 0.66).toFixed(3))}
                  scale={cornerScale}
                  mirror180
                />
              </>
            )}
          </>
        ) : null}

        {kind === "summer-dew" ? (
          <>
            <div
              className="absolute inset-0 rounded-[inherit] transition-opacity duration-500"
              style={{
                opacity: cornerOpacity,
                background:
                  "radial-gradient(148px 88px at 100% 10%, rgba(56,189,248,0.16), rgba(52,211,153,0.06) 54%, transparent 78%), radial-gradient(122px 76px at 0% 92%, rgba(125,211,252,0.12), transparent 74%)",
                boxShadow: "inset 0 1px 0 rgba(125,211,252,0.28)",
              }}
            />
            <FrameCornerTexture
              assetId="summer-dew-corner-tr"
              corner="top-right"
              widthPx={166}
              heightPx={117}
              opacity={Math.min(0.88, cornerOpacity + 0.06)}
              scale={cornerScale}
              filterCss="drop-shadow(0 1px 3px rgba(14, 116, 144, 0.22))"
            />
          </>
        ) : null}

        {/* Spring Festival gilded-crimson auspicious clouds corner ornament */}
        {festivalId === "spring-festival" ? (
          <>
            <div
              className="absolute inset-0 rounded-[inherit]"
              style={{
                opacity: 0.44,
                background:
                  "radial-gradient(144px 82px at 100% 0%, rgba(239,68,68,0.18), transparent 72%), radial-gradient(124px 72px at 0% 100%, rgba(251,191,36,0.14), transparent 72%)",
                boxShadow: "inset 0 0 0 1px rgba(251,191,36,0.24)",
              }}
            />
            <FrameCornerTexture
              assetId="festival-cny-corner-tr"
              corner="top-right"
              widthPx={164}
              heightPx={115}
              opacity={0.82}
              scale={1}
              filterCss="drop-shadow(0 1px 4px rgba(180, 83, 9, 0.26))"
            />
          </>
        ) : null}

        {/* Halloween delicate cobweb & mystic twilight corner ornament */}
        {festivalId === "halloween" ? (
          <>
            <div
              className="absolute inset-0 rounded-[inherit]"
              style={{
                opacity: 0.42,
                background:
                  "radial-gradient(140px 80px at 100% 0%, rgba(168,85,247,0.16), transparent 74%)",
              }}
            />
            <FrameCornerTexture
              assetId="festival-halloween-corner-tr"
              corner="top-right"
              widthPx={162}
              heightPx={114}
              opacity={0.8}
              scale={1}
              filterCss="drop-shadow(0 1px 4px rgba(88, 28, 135, 0.28))"
            />
          </>
        ) : null}
      </div>
    </>
  );
}
