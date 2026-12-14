/**
 * 1D cellular heightfield deposition, angle-of-repose relaxation, procedural crystalline rim frost,
 * and non-repeating 4-season physics roof buildup renderers (snow, maple, sakura/willow, dew).
 */

import type { FestivalId, SeasonalAccumulationKind } from "@prismux/appearance";

export interface RoofLandingEvent {
  readonly xNorm: number;
  readonly weight: number;
  readonly kind: SeasonalAccumulationKind;
}

type RoofLandingListener = (event: RoofLandingEvent) => void;

const landingListeners = new Set<RoofLandingListener>();

/**
 * Zero-React-rerender micro-bus bridging falling ambient particles in `ComposerSeasonalPropStage`
 * to real-time 1D heightfield deposition in `ComposerSeasonalFrameOverlay`.
 */
export function emitRoofParticleLanding(event: RoofLandingEvent): void {
  if (landingListeners.size === 0) return;
  for (const listener of landingListeners) {
    listener(event);
  }
}

export function subscribeRoofParticleLanding(listener: RoofLandingListener): () => void {
  landingListeners.add(listener);
  return () => {
    landingListeners.delete(listener);
  };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function smoothstep(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

export function hash1D(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise1D(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const a = hash1D(i + seed * 57.3);
  const b = hash1D(i + 1 + seed * 57.3);
  return a + (b - a) * u;
}

/**
 * Multi-octave fractional Brownian motion (fBm) noise in [0..1] for organic non-repeating crests.
 */
export function fbm1D(x: number, seed: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o += 1) {
    value += amp * valueNoise1D(x * freq, seed + o * 19.1);
    norm += amp;
    freq *= 2.08;
    amp *= 0.5;
  }
  return norm > 0 ? value / norm : 0.5;
}

/**
 * 1D Cellular Heightfield simulating physical snow/leaf/petal deposition with angle-of-repose
 * relaxation so landed particles organically raise local mounds and slide down steep slopes.
 */
export class SeasonalHeightfield {
  readonly binCount: number;
  readonly base: Float32Array;
  readonly depositDelta: Float32Array;
  private maxDepositPx: number;

  constructor(binCount = 160, maxDepositPx = 3.8) {
    this.binCount = Math.max(32, binCount);
    this.base = new Float32Array(this.binCount);
    this.depositDelta = new Float32Array(this.binCount);
    this.maxDepositPx = maxDepositPx;
  }

  /** Recomputes deterministic base envelope into `this.base` from an arbitrary profile fn. */
  setBaseProfile(profileFn: (xNorm: number) => number): void {
    const denom = Math.max(1, this.binCount - 1);
    for (let i = 0; i < this.binCount; i += 1) {
      this.base[i] = Math.max(0, profileFn(i / denom));
    }
  }

  /** Physically deposits material at `xNorm` and relaxes neighbors obeying angle of repose. */
  deposit(xNorm: number, amountPx: number, radiusBins = 2): void {
    const idx = Math.round(clamp01(xNorm) * (this.binCount - 1));
    const edgeGuard = smoothstep(Math.min(xNorm / 0.045, (1 - xNorm) / 0.045));
    if (edgeGuard <= 0.02) return;

    const scaled = amountPx * edgeGuard;
    for (let d = -radiusBins; d <= radiusBins; d += 1) {
      const target = idx + d;
      if (target < 1 || target >= this.binCount - 1) continue;
      const falloff = Math.cos((d / (radiusBins + 1)) * Math.PI * 0.5);
      const cur = this.depositDelta[target] ?? 0;
      this.depositDelta[target] = Math.min(this.maxDepositPx, cur + scaled * falloff);
    }
    this.relax(0.55, 2);
  }

  /** Runs cellular angle-of-repose relaxation so spikes settle into natural conical slopes. */
  relax(maxSlopePx = 0.55, iterations = 2): void {
    for (let iter = 0; iter < iterations; iter += 1) {
      for (let i = 1; i < this.binCount - 1; i += 1) {
        const curTotal = (this.base[i] ?? 0) + (this.depositDelta[i] ?? 0);
        const leftTotal = (this.base[i - 1] ?? 0) + (this.depositDelta[i - 1] ?? 0);
        const rightTotal = (this.base[i + 1] ?? 0) + (this.depositDelta[i + 1] ?? 0);

        const diffL = curTotal - leftTotal;
        const diffR = curTotal - rightTotal;
        if (diffL > maxSlopePx && (this.depositDelta[i] ?? 0) > 0) {
          const transfer = Math.min(this.depositDelta[i] ?? 0, (diffL - maxSlopePx) * 0.28);
          this.depositDelta[i] = (this.depositDelta[i] ?? 0) - transfer;
          this.depositDelta[i - 1] = Math.min(
            this.maxDepositPx,
            (this.depositDelta[i - 1] ?? 0) + transfer,
          );
        }
        if (diffR > maxSlopePx && (this.depositDelta[i] ?? 0) > 0) {
          const transfer = Math.min(this.depositDelta[i] ?? 0, (diffR - maxSlopePx) * 0.28);
          this.depositDelta[i] = (this.depositDelta[i] ?? 0) - transfer;
          this.depositDelta[i + 1] = Math.min(
            this.maxDepositPx,
            (this.depositDelta[i + 1] ?? 0) + transfer,
          );
        }
      }
    }
  }

  /** Clears transient deposited delta (e.g. on context compaction / season change). */
  clearDeposits(): void {
    this.depositDelta.fill(0);
  }

  /** Samples total height (base + physical deposition) at normalized x in [0..1]. */
  sampleAt(xNorm: number): number {
    const pos = clamp01(xNorm) * (this.binCount - 1);
    const i0 = Math.floor(pos);
    const i1 = Math.min(this.binCount - 1, i0 + 1);
    const frac = pos - i0;
    const h0 = (this.base[i0] ?? 0) + (this.depositDelta[i0] ?? 0);
    const h1 = (this.base[i1] ?? 0) + (this.depositDelta[i1] ?? 0);
    return h0 + (h1 - h0) * frac;
  }

  getTotalMaxHeight(): number {
    let maxH = 0;
    for (let i = 0; i < this.binCount; i += 1) {
      const h = (this.base[i] ?? 0) + (this.depositDelta[i] ?? 0);
      if (h > maxH) maxH = h;
    }
    return maxH;
  }
}

/**
 * Refined photorealistic winter snow height profile combining corner-first growth (0..20%)
 * with multi-octave fBm organic snowdrift ridges across 20..100%.
 * Matches reference aesthetic: sleek, crisp, finely scalloped natural snow crest hugging the bezel.
 */
export function computeSculptedWinterProfile(xNorm: number, ratio: number): number {
  const x = clamp01(xNorm);
  const r = clamp01(ratio);
  // Taper cleanly inside rounded composer corners (~3.4% left/right inset)
  const edgeFade = smoothstep(Math.min(x / 0.036, (1 - x) / 0.036));
  if (edgeFade <= 0.001) return 0;

  // Fine organic powder micro-undulation for sculpted corner snow pillows
  const cornerGrain = 0.78 + 0.44 * fbm1D(x * 28.0, 11.3, 4);

  // Corner fluffy snow pillows (0..20% ONLY occupies corners; center strictly 0)
  let cornerShape = 0;
  const leftDist = Math.abs(x - 0.1) / 0.145;
  if (leftDist < 1) {
    cornerShape = Math.max(cornerShape, Math.pow(Math.cos(leftDist * Math.PI * 0.5), 1.32));
  }
  const rightDist = Math.abs(x - 0.9) / 0.145;
  if (rightDist < 1) {
    cornerShape = Math.max(cornerShape, Math.pow(Math.cos(rightDist * Math.PI * 0.5), 1.32));
  }

  const cornerLowT = Math.min(1, r / 0.2);
  const cornerHighT = Math.max(0, (r - 0.2) / 0.8);
  const cornerHeight =
    cornerShape * (2.6 + cornerLowT * 4.2 + cornerHighT * 4.4) * cornerGrain * edgeFade;

  if (r <= 0.2) {
    return cornerHeight;
  }

  const bridgeT = smoothstep((r - 0.2) / 0.8);
  // Warped pillow-ridge mounds (~15 irregular wind-carved snow humps across width, crisp peak/trough)
  const warp = (fbm1D(x * 6.0, 13.7, 3) - 0.5) * 2.1;
  const moundA = Math.pow(Math.abs(Math.sin(x * Math.PI * 15.2 + warp)), 0.68);
  const moundB = Math.pow(Math.abs(Math.sin(x * Math.PI * 8.7 - warp * 0.7 + 1.4)), 0.85);
  const drift = fbm1D(x * 7.8, 3.7, 3);
  const crisp = fbm1D(x * 38.0, 71.4, 3);
  const ridgeProfile = 0.26 + 0.44 * moundA + 0.24 * moundB + 0.2 * drift + 0.14 * crisp;

  const shoulderLift = 0.94 + 0.12 * Math.pow(Math.abs(x - 0.5) * 2, 1.4);
  const spanHeight =
    Math.pow(bridgeT, 0.84) * (3.6 + 9.0 * bridgeT) * ridgeProfile * shoulderLift * edgeFade;

  return Math.min(15.8, Math.max(cornerHeight, spanHeight + cornerHeight * 0.16));
}

/**
 * Organic botanical pile height profile (for layered autumn maple & spring sakura mounds).
 */
export function computeSculptedBotanicalProfile(xNorm: number, ratio: number): number {
  const x = clamp01(xNorm);
  const r = clamp01(ratio);
  const edgeFade = smoothstep(Math.min(x / 0.036, (1 - x) / 0.036));
  if (edgeFade <= 0.001) return 0;

  let cornerShape = 0;
  const leftDist = Math.abs(x - 0.105) / 0.148;
  if (leftDist < 1) {
    cornerShape = Math.max(cornerShape, Math.pow(Math.cos(leftDist * Math.PI * 0.5), 1.3));
  }
  const rightDist = Math.abs(x - 0.895) / 0.148;
  if (rightDist < 1) {
    cornerShape = Math.max(cornerShape, Math.pow(Math.cos(rightDist * Math.PI * 0.5), 1.3));
  }
  const micro = 0.8 + 0.4 * fbm1D(x * 22.0, 41.7, 3);
  const cornerHeight =
    cornerShape *
    (4.0 + Math.min(1, r / 0.2) * 4.8 + Math.max(0, r - 0.2) * 6.8) *
    micro *
    edgeFade;

  if (r <= 0.2) {
    return cornerHeight;
  }
  const bridgeT = smoothstep((r - 0.2) / 0.8);
  const warp = (fbm1D(x * 5.2, 23.1, 3) - 0.5) * 1.8;
  const heaps = Math.pow(Math.abs(Math.sin(x * Math.PI * 6.8 + warp)), 0.78);
  const organic = 0.42 + 0.36 * heaps + 0.32 * fbm1D(x * 11.4, 17.8, 4);
  const spanHeight = bridgeT * (5.2 + 12.2 * bridgeT) * organic * edgeFade;
  return Math.min(20.5, Math.max(cornerHeight, spanHeight + cornerHeight * 0.22));
}

/**
 * Draws the sleek, ultra-realistic AGY-grade sculpted winter snow ridge from a live 1D heightfield.
 * Zero artificial tiling; fine organic powder silhouette + 3-layer subsurface glacier shading + delicate icicles.
 */
export function renderPhysicsSnowRidge(
  ctx: CanvasRenderingContext2D,
  width: number,
  baselineY: number,
  heightfield: SeasonalHeightfield,
  ratio: number,
  isDark: boolean,
): void {
  const stepPx = 2; // 2px fine sampling reproduces crisp wind-sculpted powder snow edge
  const samples = Math.max(48, Math.ceil(width / stepPx));
  const xs = new Float32Array(samples + 1);
  const hs = new Float32Array(samples + 1);
  let maxH = 0;

  for (let i = 0; i <= samples; i += 1) {
    const xNorm = i / samples;
    const x = xNorm * width;
    const h = heightfield.sampleAt(xNorm);
    xs[i] = x;
    hs[i] = h;
    if (h > maxH) maxH = h;
  }

  if (maxH <= 0.25) return;

  // Split into contiguous snow segments so 0..20% shows clean corner pillows with open center
  const segments: Array<{ start: number; end: number }> = [];
  let segStart = -1;
  for (let i = 0; i <= samples; i += 1) {
    const h = hs[i] ?? 0;
    if (h > 0.22 && segStart === -1) {
      segStart = i;
    } else if (h <= 0.22 && segStart !== -1) {
      segments.push({ start: Math.max(0, segStart - 1), end: i });
      segStart = -1;
    }
  }
  if (segStart !== -1) {
    segments.push({ start: Math.max(0, segStart - 1), end: samples });
  }

  // Sleek snow seating ~1.5px above the rounded glass bezel (matching reference's crisp bezel reveal)
  const seatY = baselineY - 1.5;

  for (const seg of segments) {
    const xFirst = xs[seg.start] ?? 0;
    const xLast = xs[seg.end] ?? width;
    let segMaxH = 0;
    for (let i = seg.start; i <= seg.end; i += 1) {
      const h = hs[i] ?? 0;
      if (h > segMaxH) segMaxH = h;
    }
    if (segMaxH <= 0.3) continue;

    // 1. Subtle cool-slate contact shadow hugging the top glass bezel directly below the snow ridge
    ctx.save();
    const contactGrad = ctx.createLinearGradient(0, seatY - 0.4, 0, seatY + 3.2);
    contactGrad.addColorStop(0, isDark ? "rgba(10, 15, 30, 0.62)" : "rgba(51, 88, 132, 0.24)");
    contactGrad.addColorStop(1, "rgba(10, 15, 30, 0)");
    ctx.fillStyle = contactGrad;
    ctx.fillRect(xFirst + 1, seatY, Math.max(0, xLast - xFirst - 2), 3.2);
    ctx.restore();

    // 2. Main sculpted snow body clipped to high-frequency organic powder silhouette
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xFirst, seatY + 0.4);
    for (let i = seg.start; i <= seg.end; i += 1) {
      const px = xs[i] ?? 0;
      const py = seatY - (hs[i] ?? 0);
      if (i === seg.start) {
        ctx.lineTo(px, py);
      } else {
        const prevX = xs[i - 1] ?? px;
        const prevY = seatY - (hs[i - 1] ?? 0);
        ctx.quadraticCurveTo(prevX, prevY, (prevX + px) * 0.5, (prevY + py) * 0.5);
      }
    }
    ctx.lineTo(xLast, seatY + 0.4);
    ctx.closePath();
    ctx.clip();

    // Layer 2a: Cool-white luminous powder crest shading
    const bodyGrad = ctx.createLinearGradient(0, seatY - segMaxH - 1, 0, seatY + 0.8);
    if (isDark) {
      bodyGrad.addColorStop(0, "#ffffff");
      bodyGrad.addColorStop(0.45, "#ecf3fd");
      bodyGrad.addColorStop(0.76, "#cfe0f5");
      bodyGrad.addColorStop(1, "#a9c2e0");
    } else {
      bodyGrad.addColorStop(0, "#ffffff");
      bodyGrad.addColorStop(0.5, "#eef5fd");
      bodyGrad.addColorStop(0.82, "#cddff4");
      bodyGrad.addColorStop(1, "#a7c3e4");
    }
    ctx.fillStyle = bodyGrad;
    ctx.fillRect(xFirst - 1, seatY - segMaxH - 2, xLast - xFirst + 2, segMaxH + 4);

    // Layer 2b: Contoured subsurface glacier-blue belly following every individual snow mound
    ctx.beginPath();
    ctx.moveTo(xFirst, seatY + 0.8);
    for (let i = seg.start; i <= seg.end; i += 1) {
      const px = xs[i] ?? 0;
      const h = hs[i] ?? 0;
      const bellyRatio = 0.38 + 0.2 * fbm1D((px / Math.max(1, width)) * 18.0, 91.2, 3);
      ctx.lineTo(px, seatY - h * bellyRatio);
    }
    ctx.lineTo(xLast, seatY + 0.8);
    ctx.closePath();
    const bellyGrad = ctx.createLinearGradient(0, seatY - segMaxH * 0.55, 0, seatY + 0.8);
    bellyGrad.addColorStop(0, isDark ? "rgba(218, 232, 250, 0.25)" : "rgba(210, 228, 248, 0.25)");
    bellyGrad.addColorStop(
      0.55,
      isDark ? "rgba(176, 202, 234, 0.52)" : "rgba(166, 198, 234, 0.44)",
    );
    bellyGrad.addColorStop(1, isDark ? "rgba(134, 166, 206, 0.68)" : "rgba(126, 164, 210, 0.54)");
    ctx.fillStyle = bellyGrad;
    ctx.fill();

    // Layer 2c: Ultra-fine crystalline powder speckle micro-texture
    const grainCount = Math.min(260, Math.round((xLast - xFirst) * 0.42));
    for (let g = 0; g < grainCount; g += 1) {
      const t = hash1D(g * 17.3 + seg.start * 3.1);
      const gx = xFirst + t * (xLast - xFirst);
      const sampleIdx = Math.min(
        seg.end,
        Math.max(seg.start, Math.round(seg.start + t * (seg.end - seg.start))),
      );
      const localH = hs[sampleIdx] ?? 0;
      if (localH < 1.2) continue;
      const gy = seatY - hash1D(g * 31.9 + 5.7) * localH * 0.92;
      const bright = hash1D(g * 7.1) > 0.34;
      ctx.fillStyle = bright
        ? "rgba(255, 255, 255, 0.72)"
        : isDark
          ? "rgba(148, 179, 214, 0.34)"
          : "rgba(148, 179, 214, 0.28)";
      ctx.fillRect(gx, gy, 1.0, 1.0);
    }

    // Bottom seam ambient occlusion right where snow meets glass top border
    const bottomAo = ctx.createLinearGradient(0, seatY - 2.0, 0, seatY + 0.5);
    bottomAo.addColorStop(0, "rgba(120, 152, 192, 0)");
    bottomAo.addColorStop(1, isDark ? "rgba(92, 124, 168, 0.58)" : "rgba(116, 154, 198, 0.46)");
    ctx.fillStyle = bottomAo;
    ctx.fillRect(xFirst, seatY - 2.0, xLast - xFirst, 2.8);
    ctx.restore();

    // 3. Delicate crisp sunlit crest highlight (1px fine powder edge)
    ctx.save();
    ctx.beginPath();
    for (let i = seg.start; i <= seg.end; i += 1) {
      const px = xs[i] ?? 0;
      const py = seatY - (hs[i] ?? 0) + 0.35;
      if (i === seg.start) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    if (!isDark) {
      ctx.strokeStyle = "rgba(148, 180, 214, 0.46)";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
    ctx.lineWidth = 0.85;
    ctx.stroke();
    ctx.restore();
  }
  void ratio;
}

/**
 * Draws a single botanical 5-lobe serrated autumn maple leaf or golden fan-shaped ginkgo leaf
 * with internal gradient, dark rim shadow, and delicate palmate veins.
 */
function drawDetailedAutumnLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  scale: number,
  rot: number,
  tiltY: number,
  isGinkgo: boolean,
  layer: 0 | 1 | 2,
  seed: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale * tiltY);

  if (isGinkgo) {
    const gGrad = ctx.createLinearGradient(0, -6.5, 0, 5.5);
    if (layer === 0) {
      gGrad.addColorStop(0, "#b45309");
      gGrad.addColorStop(1, "#78350f");
    } else if (layer === 1) {
      gGrad.addColorStop(0, "#fbbf24");
      gGrad.addColorStop(0.65, "#d97706");
      gGrad.addColorStop(1, "#92400e");
    } else {
      gGrad.addColorStop(0, "#fef08a");
      gGrad.addColorStop(0.45, "#facc15");
      gGrad.addColorStop(1, "#ca8a04");
    }
    ctx.beginPath();
    ctx.moveTo(0, 5.8);
    ctx.quadraticCurveTo(-7.6, 0.6, -6.6, -5.0);
    ctx.quadraticCurveTo(-2.5, -7.4, -0.5, -4.4);
    ctx.lineTo(0, -2.4);
    ctx.lineTo(0.5, -4.4);
    ctx.quadraticCurveTo(2.5, -7.4, 6.6, -5.0);
    ctx.quadraticCurveTo(7.6, 0.6, 0, 5.8);
    ctx.closePath();
    ctx.fillStyle = gGrad;
    ctx.fill();
    ctx.strokeStyle = "rgba(120, 53, 15, 0.45)";
    ctx.lineWidth = 0.55;
    ctx.stroke();

    if (layer >= 1) {
      ctx.strokeStyle = "rgba(254, 249, 195, 0.42)";
      ctx.lineWidth = 0.45;
      ctx.beginPath();
      ctx.moveTo(0, 4.6);
      ctx.lineTo(-3.4, -4.2);
      ctx.moveTo(0, 4.6);
      ctx.lineTo(0, -2.6);
      ctx.moveTo(0, 4.6);
      ctx.lineTo(3.4, -4.2);
      ctx.stroke();
    }
  } else {
    const huePick = hash1D(seed * 13.7);
    const mGrad = ctx.createLinearGradient(0, -8.8, 0, 6.2);
    if (layer === 0) {
      mGrad.addColorStop(0, huePick > 0.5 ? "#991b1b" : "#9a3412");
      mGrad.addColorStop(1, "#450a0a");
    } else if (layer === 1) {
      mGrad.addColorStop(0, huePick > 0.55 ? "#ef4444" : "#f97316");
      mGrad.addColorStop(0.6, huePick > 0.55 ? "#b91c1c" : "#c2410c");
      mGrad.addColorStop(1, "#7c2d12");
    } else {
      mGrad.addColorStop(0, huePick > 0.5 ? "#fb7185" : "#fbbf24");
      mGrad.addColorStop(0.42, huePick > 0.5 ? "#dc2626" : "#ea580c");
      mGrad.addColorStop(1, "#991b1b");
    }
    ctx.beginPath();
    ctx.moveTo(0, -8.8);
    ctx.lineTo(1.6, -4.4);
    ctx.lineTo(3.4, -5.6);
    ctx.lineTo(2.7, -3.2);
    ctx.lineTo(7.2, -5.2);
    ctx.lineTo(5.6, -1.8);
    ctx.lineTo(8.6, 0.8);
    ctx.lineTo(4.6, 2.2);
    ctx.lineTo(5.4, 4.6);
    ctx.lineTo(2.2, 3.6);
    ctx.lineTo(0, 5.2);
    ctx.lineTo(-2.2, 3.6);
    ctx.lineTo(-5.4, 4.6);
    ctx.lineTo(-4.6, 2.2);
    ctx.lineTo(-8.6, 0.8);
    ctx.lineTo(-5.6, -1.8);
    ctx.lineTo(-7.2, -5.2);
    ctx.lineTo(-2.7, -3.2);
    ctx.lineTo(-3.4, -5.6);
    ctx.lineTo(-1.6, -4.4);
    ctx.closePath();
    ctx.fillStyle = mGrad;
    ctx.fill();
    ctx.strokeStyle = layer === 0 ? "rgba(69, 10, 10, 0.62)" : "rgba(124, 45, 18, 0.44)";
    ctx.lineWidth = 0.52;
    ctx.stroke();

    if (layer >= 1) {
      ctx.strokeStyle = layer === 2 ? "rgba(254, 243, 199, 0.58)" : "rgba(254, 215, 170, 0.38)";
      ctx.lineWidth = 0.48;
      ctx.beginPath();
      ctx.moveTo(0, 4.2);
      ctx.lineTo(0, -6.6);
      ctx.moveTo(0, 1.0);
      ctx.lineTo(5.4, -3.2);
      ctx.moveTo(0, 1.0);
      ctx.lineTo(-5.4, -3.2);
      ctx.moveTo(0, 2.6);
      ctx.lineTo(4.2, 1.0);
      ctx.moveTo(0, 2.6);
      ctx.lineTo(-4.2, 1.0);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Draws a lush, zero-repetition 3-depth physical autumn maple & ginkgo leaf pile driven by
 * the live 1D `heightfield`. Every single leaf has unique rotation, perspective foreshortening,
 * color depth, and realistic cast shadow onto leaves beneath it.
 */
export function renderPhysicsMaplePile(
  ctx: CanvasRenderingContext2D,
  width: number,
  baselineY: number,
  heightfield: SeasonalHeightfield,
  ratio: number,
  isDark: boolean,
): void {
  const maxH = heightfield.getTotalMaxHeight();
  if (maxH <= 0.4) return;

  // 1. Deep occluded leaf-litter shadow bed following the heightfield contour (zero bald holes)
  const bedSamples = Math.max(48, Math.ceil(width / 4));
  ctx.save();
  ctx.beginPath();
  let inSeg = false;
  for (let i = 0; i <= bedSamples; i += 1) {
    const xNorm = i / bedSamples;
    const x = xNorm * width;
    const h = heightfield.sampleAt(xNorm);
    if (h > 0.6) {
      const y = baselineY - h * 0.56;
      if (!inSeg) {
        ctx.moveTo(x, baselineY + 1.4);
        ctx.lineTo(x, y);
        inSeg = true;
      } else {
        ctx.lineTo(x, y);
      }
    } else if (inSeg) {
      ctx.lineTo(x, baselineY + 1.4);
      ctx.closePath();
      inSeg = false;
    }
  }
  if (inSeg) {
    ctx.lineTo(width, baselineY + 1.4);
    ctx.closePath();
  }
  const bedGrad = ctx.createLinearGradient(0, baselineY - maxH * 0.6, 0, baselineY + 2);
  bedGrad.addColorStop(0, isDark ? "rgba(124, 34, 12, 0.68)" : "rgba(154, 52, 18, 0.44)");
  bedGrad.addColorStop(0.65, isDark ? "rgba(69, 14, 8, 0.88)" : "rgba(120, 32, 12, 0.62)");
  bedGrad.addColorStop(1, isDark ? "rgba(28, 10, 6, 0.85)" : "rgba(88, 24, 10, 0.45)");
  ctx.fillStyle = bedGrad;
  ctx.fill();
  ctx.restore();

  // 2. Stratified jittered 3-depth physical piling (guaranteed zero gaps, 100% organic variety)
  const totalLeaves = Math.min(
    340,
    Math.max(48, Math.round((width / 3.1) * (0.36 + 0.64 * ratio))),
  );
  for (let layer = 0 as 0 | 1 | 2; layer <= 2; layer = (layer + 1) as 0 | 1 | 2) {
    const layerCount = Math.round(totalLeaves * (layer === 0 ? 0.38 : layer === 1 ? 0.36 : 0.26));
    ctx.save();
    if (layer > 0) {
      ctx.shadowColor = isDark ? "rgba(20, 6, 2, 0.58)" : "rgba(120, 42, 14, 0.28)";
      ctx.shadowBlur = layer === 2 ? 3.0 : 2.0;
      ctx.shadowOffsetY = 1.2;
    }

    for (let i = 0; i < layerCount; i += 1) {
      const seed = layer * 1009 + i * 37.13;
      const jitter = 0.14 + hash1D(seed + 1.7) * 0.72;
      const xNorm = 0.024 + ((i + jitter) / Math.max(1, layerCount)) * 0.952;
      const h = heightfield.sampleAt(xNorm);
      if (h < 0.9) continue;

      const lx = xNorm * width;
      // Back layer fills full sculpted mound; front layer drapes gently over the bezel edge
      const yFrac =
        layer === 0
          ? 0.22 + hash1D(seed + 5.3) * 0.72
          : layer === 1
            ? 0.06 + hash1D(seed + 7.9) * 0.7
            : -0.06 + hash1D(seed + 11.1) * 0.56;
      const ly = baselineY - yFrac * h + 0.8;
      const rot = (hash1D(seed + 19.4) - 0.5) * 2.6;
      const tiltY = 0.58 + hash1D(seed + 23.7) * 0.38;
      const moundBoost = Math.min(0.24, h * 0.012);
      const scale =
        (layer === 0 ? 0.76 : layer === 1 ? 0.8 : 0.84) + hash1D(seed + 29.2) * 0.44 + moundBoost;
      const isGinkgo = hash1D(seed + 41.3) > 0.76;
      drawDetailedAutumnLeaf(ctx, lx, ly, scale, rot, tiltY, isGinkgo, layer, seed);
    }
    ctx.restore();
  }
}

/**
 * Draws a lush, stratified 3-depth physical spring sakura petal drift (or solemn Qingming willow leaves).
 */
export function renderPhysicsSakuraPile(
  ctx: CanvasRenderingContext2D,
  width: number,
  baselineY: number,
  heightfield: SeasonalHeightfield,
  ratio: number,
  festivalId: FestivalId | null,
  isDark: boolean,
): void {
  const maxH = heightfield.getTotalMaxHeight();
  if (maxH <= 0.4) return;

  const isQingming = festivalId === "qingming";

  // 1. Dreamy translucent petal-drift cushion bed following the heightfield contour
  if (!isQingming) {
    const bedSamples = Math.max(48, Math.ceil(width / 4));
    ctx.save();
    ctx.beginPath();
    let inSeg = false;
    for (let i = 0; i <= bedSamples; i += 1) {
      const xNorm = i / bedSamples;
      const x = xNorm * width;
      const h = heightfield.sampleAt(xNorm);
      if (h > 0.6) {
        const y = baselineY - h * 0.54;
        if (!inSeg) {
          ctx.moveTo(x, baselineY + 1.2);
          ctx.lineTo(x, y);
          inSeg = true;
        } else {
          ctx.lineTo(x, y);
        }
      } else if (inSeg) {
        ctx.lineTo(x, baselineY + 1.2);
        ctx.closePath();
        inSeg = false;
      }
    }
    if (inSeg) {
      ctx.lineTo(width, baselineY + 1.2);
      ctx.closePath();
    }
    const bedGrad = ctx.createLinearGradient(0, baselineY - maxH * 0.6, 0, baselineY + 1.5);
    bedGrad.addColorStop(0, isDark ? "rgba(244, 166, 204, 0.56)" : "rgba(249, 168, 212, 0.48)");
    bedGrad.addColorStop(0.6, isDark ? "rgba(219, 108, 158, 0.66)" : "rgba(236, 72, 153, 0.34)");
    bedGrad.addColorStop(1, isDark ? "rgba(131, 36, 82, 0.68)" : "rgba(190, 24, 93, 0.28)");
    ctx.fillStyle = bedGrad;
    ctx.fill();
    ctx.restore();
  }

  // 2. Stratified jittered 3-depth piling so petals form rich plush drifts with zero bald holes
  const count = isQingming
    ? Math.min(72, Math.max(18, Math.round((width / 12) * (0.4 + 0.6 * ratio))))
    : Math.min(320, Math.max(46, Math.round((width / 3.3) * (0.36 + 0.64 * ratio))));

  for (let layer = 0; layer <= 2; layer += 1) {
    const layerCount = Math.round(count * (layer === 0 ? 0.38 : layer === 1 ? 0.36 : 0.26));
    ctx.save();
    if (layer > 0) {
      ctx.shadowColor = isQingming
        ? "rgba(6, 78, 59, 0.34)"
        : isDark
          ? "rgba(80, 12, 42, 0.38)"
          : "rgba(190, 24, 93, 0.18)";
      ctx.shadowBlur = 2.0;
      ctx.shadowOffsetY = 0.9;
    }

    for (let i = 0; i < layerCount; i += 1) {
      const seed = layer * 977 + i * 43.7;
      const jitter = 0.14 + hash1D(seed + 2.1) * 0.72;
      const xNorm = 0.026 + ((i + jitter) / Math.max(1, layerCount)) * 0.948;
      const h = heightfield.sampleAt(xNorm);
      if (h < 0.85) continue;

      const px = xNorm * width;
      const yFrac =
        layer === 0
          ? 0.2 + hash1D(seed + 9.3) * 0.74
          : layer === 1
            ? 0.06 + hash1D(seed + 9.3) * 0.68
            : -0.05 + hash1D(seed + 9.3) * 0.56;
      const py = baselineY - yFrac * h * 0.86 + 0.7;
      const rot = (hash1D(seed + 15.1) - 0.5) * 2.5;
      const scale =
        (layer === 0 ? 0.74 : layer === 1 ? 0.78 : 0.82) +
        hash1D(seed + 21.7) * 0.44 +
        Math.min(0.2, h * 0.01);

      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(rot);
      ctx.scale(scale, scale * (0.62 + hash1D(seed + 33.1) * 0.36));

      if (isQingming) {
        // Tender willow leaf with quiet celadon-jade gradient
        const wGrad = ctx.createLinearGradient(0, -6.5, 0, 6.5);
        wGrad.addColorStop(0, layer === 2 ? "#a7f3d0" : "#6ee7b7");
        wGrad.addColorStop(1, layer === 0 ? "#047857" : "#10b981");
        ctx.beginPath();
        ctx.moveTo(0, -6.8);
        ctx.quadraticCurveTo(2.4, -0.5, 0, 6.8);
        ctx.quadraticCurveTo(-2.4, -0.5, 0, -6.8);
        ctx.closePath();
        ctx.fillStyle = wGrad;
        ctx.fill();
      } else {
        // Cherry blossom petal with apical cleft notch & warm pink depth
        const pGrad = ctx.createRadialGradient(0, 2.5, 0.5, 0, -1, 6.8);
        if (layer === 0) {
          pGrad.addColorStop(0, "#f9a8d4");
          pGrad.addColorStop(1, "#db2777");
        } else if (layer === 1) {
          pGrad.addColorStop(0, "#ffe4e6");
          pGrad.addColorStop(0.55, "#fbcfe8");
          pGrad.addColorStop(1, "#f472b6");
        } else {
          pGrad.addColorStop(0, "#ffffff");
          pGrad.addColorStop(0.5, "#ffe4e6");
          pGrad.addColorStop(1, "#f9a8d4");
        }
        ctx.beginPath();
        ctx.moveTo(0, 5.4);
        ctx.bezierCurveTo(4.8, 3.2, 5.4, -2.5, 2.3, -5.8);
        ctx.lineTo(0, -3.5);
        ctx.lineTo(-2.3, -5.8);
        ctx.bezierCurveTo(-5.4, -2.5, -4.8, 3.2, 0, 5.4);
        ctx.closePath();
        ctx.fillStyle = pGrad;
        ctx.fill();
        ctx.strokeStyle = isDark ? "rgba(255, 241, 242, 0.34)" : "rgba(219, 39, 119, 0.22)";
        ctx.lineWidth = 0.45;
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }
}

/**
 * Draws refined procedural inner-rim glass effects (winter frosted-mist & whisper-thin ice needles,
 * autumn amber sunset rim glow + backlit leaf glaze, spring sakura blush mist, summer dew beads).
 */
export function renderProceduralRimGlassEffect(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  kind: SeasonalAccumulationKind,
  festivalId: FestivalId | null,
  ratio: number,
  isDark: boolean,
): void {
  ctx.clearRect(0, 0, width, height);
  if (width < 40 || height < 24) return;

  const strength = 0.28 + clamp01(ratio) * 0.72;

  if (kind === "winter-snow") {
    // 1. Soft frosted glass ice-mist hugging right perimeter & gentle bottom-left corner (matching reference)
    const frostZones = [
      { cx: width + 4, cy: 0, rx: 135 + ratio * 115, ry: height * 0.96, a: 0.22 * strength },
      { cx: width + 4, cy: height, rx: 105 + ratio * 90, ry: height * 0.8, a: 0.16 * strength },
      { cx: -2, cy: height + 2, rx: 72 + ratio * 56, ry: height * 0.62, a: 0.13 * strength },
      { cx: -2, cy: -2, rx: 46 + ratio * 38, ry: height * 0.44, a: 0.06 * strength },
    ];
    for (const z of frostZones) {
      ctx.save();
      ctx.translate(z.cx, z.cy);
      ctx.scale(1, z.ry / Math.max(1, z.rx));
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, z.rx);
      const rgb = isDark ? "226, 240, 255" : "186, 224, 252";
      g.addColorStop(0, `rgba(${rgb}, ${z.a.toFixed(3)})`);
      g.addColorStop(0.45, `rgba(${rgb}, ${(z.a * 0.4).toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, z.rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. Whisper-thin, restrained crystalline ice needles (zero chaotic spiderweb clutter)
    const drawDelicateIceNeedles = (
      originX: number,
      originY: number,
      baseAngle: number,
      spreadRad: number,
      maxLen: number,
      branches: number,
      maxAlpha: number,
      seedBase: number,
    ) => {
      ctx.save();
      ctx.lineCap = "round";
      for (let b = 0; b < branches; b += 1) {
        const s = seedBase + b * 31.7;
        const jitterX = (hash1D(s + 1.1) - 0.5) * 14;
        const jitterY = (hash1D(s + 2.3) - 0.5) * 16;
        const sx = Math.max(0, Math.min(width, originX + jitterX));
        const sy = Math.max(0, Math.min(height, originY + jitterY));
        const ang = baseAngle + (hash1D(s + 3.7) - 0.5) * spreadRad;
        const len = maxLen * (0.4 + 0.6 * hash1D(s + 5.1)) * (0.55 + 0.45 * strength);
        const ex = sx + Math.cos(ang) * len;
        const ey = sy + Math.sin(ang) * len;

        const lg = ctx.createLinearGradient(sx, sy, ex, ey);
        const edgeA = maxAlpha * strength * (0.5 + 0.5 * hash1D(s + 7.9));
        lg.addColorStop(
          0,
          isDark
            ? `rgba(244, 250, 255, ${edgeA.toFixed(3)})`
            : `rgba(125, 196, 248, ${edgeA.toFixed(3)})`,
        );
        lg.addColorStop(
          0.55,
          isDark
            ? `rgba(210, 232, 252, ${(edgeA * 0.36).toFixed(3)})`
            : `rgba(147, 197, 253, ${(edgeA * 0.34).toFixed(3)})`,
        );
        lg.addColorStop(1, "rgba(224, 242, 254, 0)");

        ctx.strokeStyle = lg;
        ctx.lineWidth = 0.35 + hash1D(s + 11.3) * 0.32;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Subtle 60-degree feathery crystal barbs
        const barbs = 1 + Math.floor(hash1D(s + 13.1) * 2);
        for (let k = 1; k <= barbs; k += 1) {
          const frac = k / (barbs + 1.3);
          const bx = sx + (ex - sx) * frac;
          const by = sy + (ey - sy) * frac;
          const bLen = len * (0.24 - frac * 0.1) * (0.6 + 0.4 * hash1D(s + k * 9.3));
          for (const dir of [-1, 1] as const) {
            const bAng = ang + dir * (Math.PI / 3 + (hash1D(s + k * 5.1 + dir) - 0.5) * 0.22);
            ctx.strokeStyle = isDark
              ? `rgba(232, 244, 255, ${(edgeA * (0.42 - frac * 0.25)).toFixed(3)})`
              : `rgba(125, 196, 248, ${(edgeA * (0.38 - frac * 0.22)).toFixed(3)})`;
            ctx.lineWidth = 0.32;
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(bx + Math.cos(bAng) * bLen, by + Math.sin(bAng) * bLen);
            ctx.stroke();
          }
        }
      }
      ctx.restore();
    };

    // Restrained right-rim & top-right frost filigree + whisper-soft bottom-left corner hairlines
    drawDelicateIceNeedles(
      width - 1,
      6,
      Math.PI * 0.78,
      1.0,
      56 + ratio * 34,
      Math.round(5 + ratio * 5),
      isDark ? 0.34 : 0.32,
      101,
    );
    drawDelicateIceNeedles(
      width - 1,
      height * 0.52,
      Math.PI,
      1.1,
      44 + ratio * 24,
      Math.round(3 + ratio * 4),
      isDark ? 0.26 : 0.26,
      307,
    );
    drawDelicateIceNeedles(
      width - 2,
      height - 4,
      -Math.PI * 0.78,
      0.9,
      42 + ratio * 22,
      Math.round(3 + ratio * 3),
      isDark ? 0.24 : 0.24,
      509,
    );
    drawDelicateIceNeedles(
      2,
      height - 3,
      -Math.PI * 0.22,
      0.85,
      24 + ratio * 18,
      Math.round(2 + ratio * 3),
      isDark ? 0.22 : 0.22,
      701,
    );

    // 3. Signature ultra-fine frosted-glass granular rime powder stippling
    const speckCount = Math.round(260 + ratio * 340);
    for (let i = 0; i < speckCount; i += 1) {
      const s = i * 41.3 + 7.1;
      const zone = hash1D(s);
      let px: number;
      let py: number;
      let edgeFactor: number;
      if (zone < 0.62) {
        // Right frosted rim band (strongest, fading delicately inward)
        const maxD = 64 + ratio * 84;
        const d = Math.pow(hash1D(s + 1.3), 2.15) * maxD;
        px = width - d;
        py = hash1D(s + 2.7) * height;
        edgeFactor = 1 - d / maxD;
      } else if (zone < 0.84) {
        // Subtle bottom-left corner frost dust (tightly hugging curve, clear of text)
        const maxD = 42 + ratio * 36;
        const d = Math.pow(hash1D(s + 3.1), 2.1) * maxD;
        px = d;
        py = height - Math.pow(hash1D(s + 4.3), 1.4) * (height * 0.65);
        edgeFactor = 1 - d / maxD;
      } else {
        // Top & bottom thin crystal frost hairline
        px = hash1D(s + 5.7) * width;
        const top = hash1D(s + 6.9) > 0.45;
        const maxD = 12 + ratio * 10;
        const d = Math.pow(hash1D(s + 8.3), 2.2) * maxD;
        py = top ? d : height - d;
        edgeFactor = 1 - d / maxD;
      }
      const alpha =
        (isDark ? 0.46 : 0.36) *
        strength *
        (0.2 + 0.8 * edgeFactor) *
        (0.35 + 0.65 * hash1D(s + 11.7));
      const sz = 0.55 + hash1D(s + 13.9) * 0.95;
      ctx.fillStyle = isDark
        ? `rgba(240, 249, 255, ${alpha.toFixed(3)})`
        : `rgba(147, 197, 253, ${alpha.toFixed(3)})`;
      ctx.fillRect(px, py, sz, sz);
    }
    return;
  }

  if (kind === "autumn-leaves") {
    // 1. Warm amber-russet sunset glaze along right & bottom-left glass rims (zero icy grit)
    const warmZones = [
      {
        cx: width + 4,
        cy: 0,
        rx: 135 + ratio * 95,
        ry: height * 0.95,
        rgb: "251, 146, 60",
        a: 0.14 * strength,
      },
      {
        cx: width + 4,
        cy: height,
        rx: 110 + ratio * 75,
        ry: height * 0.78,
        rgb: "245, 158, 11",
        a: 0.11 * strength,
      },
      {
        cx: -2,
        cy: height + 2,
        rx: 84 + ratio * 55,
        ry: height * 0.64,
        rgb: "234, 88, 12",
        a: 0.1 * strength,
      },
    ];
    for (const z of warmZones) {
      ctx.save();
      ctx.translate(z.cx, z.cy);
      ctx.scale(1, z.ry / Math.max(1, z.rx));
      const g = ctx.createRadialGradient(0, 0, 2, 0, 0, z.rx);
      g.addColorStop(0, `rgba(${z.rgb}, ${z.a.toFixed(3)})`);
      g.addColorStop(0.5, `rgba(${z.rgb}, ${(z.a * 0.35).toFixed(3)})`);
      g.addColorStop(1, `rgba(${z.rgb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, z.rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. Soft sunlit golden bokeh pollen orbs (translucent radial glow, never harsh dots)
    const bokehCount = Math.round(18 + ratio * 20);
    for (let i = 0; i < bokehCount; i += 1) {
      const s = i * 33.7 + 5.3;
      const rightSide = hash1D(s) < 0.68;
      const maxD = 88 + ratio * 52;
      const dist = Math.pow(hash1D(s + 1.9), 1.45) * maxD;
      const px = rightSide ? width - dist : dist;
      const py = rightSide ? hash1D(s + 2.7) * height : height * (0.35 + 0.65 * hash1D(s + 3.1));
      const r = 1.6 + hash1D(s + 9.3) * 3.0;
      const a = 0.24 * strength * (1 - dist / maxD) * (0.45 + 0.55 * hash1D(s + 7.1));
      const g = ctx.createRadialGradient(px, py, 0.2, px, py, r);
      const rgb = i % 3 === 0 ? "253, 224, 71" : "251, 146, 60";
      g.addColorStop(0, `rgba(${rgb}, ${a.toFixed(3)})`);
      g.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
    return;
  }

  if (kind === "summer-dew") {
    // Realistic spherical condensation micro-droplets clinging to right & bottom-left glass walls
    const dropCount = Math.round(28 + ratio * 48);
    for (let i = 0; i < dropCount; i += 1) {
      const s = i * 47.9 + 11.1;
      const rightSide = hash1D(s) < 0.65;
      const dist = Math.pow(hash1D(s + 1.7), 1.55) * (58 + ratio * 52);
      const px = rightSide ? width - 4 - dist : 4 + dist;
      const py = rightSide
        ? 6 + hash1D(s + 2.9) * (height - 12)
        : height - 6 - hash1D(s + 3.7) * (height * 0.65);
      const r = 1.1 + hash1D(s + 5.3) * 2.4;
      const fade = 1 - dist / (64 + ratio * 52);
      ctx.save();
      ctx.globalAlpha = Math.max(0.15, fade * strength * 0.78);
      const g = ctx.createRadialGradient(px - r * 0.3, py - r * 0.3, 0.2, px, py, r);
      g.addColorStop(0, "rgba(255, 255, 255, 0.9)");
      g.addColorStop(0.55, isDark ? "rgba(186, 230, 253, 0.35)" : "rgba(56, 189, 248, 0.36)");
      g.addColorStop(1, isDark ? "rgba(125, 211, 252, 0.62)" : "rgba(14, 165, 233, 0.45)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    return;
  }

  // Spring (Soft cherry-blossom rose mist glaze OR Qingming soft celadon mist — zero icy grit)
  const isQingming = festivalId === "qingming";
  const mistRgb = isQingming ? "110, 231, 183" : "249, 168, 212";
  const mistZones = [
    { cx: width + 4, cy: 0, rx: 130 + ratio * 85, ry: height * 0.94, a: 0.14 * strength },
    { cx: width + 4, cy: height, rx: 100 + ratio * 65, ry: height * 0.78, a: 0.1 * strength },
    { cx: -2, cy: height + 2, rx: 78 + ratio * 50, ry: height * 0.62, a: 0.09 * strength },
  ];
  for (const z of mistZones) {
    ctx.save();
    ctx.translate(z.cx, z.cy);
    ctx.scale(1, z.ry / Math.max(1, z.rx));
    const g = ctx.createRadialGradient(0, 0, 2, 0, 0, z.rx);
    g.addColorStop(0, `rgba(${mistRgb}, ${z.a.toFixed(3)})`);
    g.addColorStop(0.5, `rgba(${mistRgb}, ${(z.a * 0.35).toFixed(3)})`);
    g.addColorStop(1, `rgba(${mistRgb}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, z.rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  const bokehCount = Math.round(16 + ratio * 18);
  for (let i = 0; i < bokehCount; i += 1) {
    const s = i * 29.3 + 4.1;
    const rightSide = hash1D(s) < 0.66;
    const maxD = 82 + ratio * 48;
    const dist = Math.pow(hash1D(s + 1.7), 1.45) * maxD;
    const px = rightSide ? width - dist : dist;
    const py = rightSide ? hash1D(s + 2.3) * height : height * (0.35 + 0.65 * hash1D(s + 3.7));
    const r = 1.6 + hash1D(s + 8.9) * 2.8;
    const a = 0.22 * strength * (1 - dist / maxD) * (0.45 + 0.55 * hash1D(s + 6.7));
    const g = ctx.createRadialGradient(px, py, 0.2, px, py, r);
    const rgb = isQingming ? "167, 243, 208" : i % 2 === 0 ? "255, 228, 230" : "249, 168, 212";
    g.addColorStop(0, `rgba(${rgb}, ${a.toFixed(3)})`);
    g.addColorStop(1, `rgba(${rgb}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }
}
