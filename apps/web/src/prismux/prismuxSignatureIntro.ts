/** Prismux 默认极简开屏引擎：手写签名落墨 → WebGL Mipmap 烟雾模糊 → 左上角 Logo 汇聚。 */

export const PRISMUX_SIGNATURE_LETTERS = ["P", "r", "i", "s", "m", "u", "x"] as const;

export const PRISMUX_SIGNATURE_WRITE_DURATION_SEC = 1.35;
export const PRISMUX_SIGNATURE_HOLD_DURATION_SEC = 0.04;
export const PRISMUX_SIGNATURE_SMOKE_DURATION_SEC = 0.58;
export const PRISMUX_SIGNATURE_BACKDROP_FADE_DELAY_SEC = 0.02;
export const PRISMUX_SIGNATURE_BACKDROP_FADE_DURATION_SEC = 0.34;
export const PRISMUX_SIGNATURE_CONVERGE_DELAY_SEC = 0.06;
export const PRISMUX_SIGNATURE_CONVERGE_DURATION_SEC = 0.44;
export const PRISMUX_SIGNATURE_SETTLE_CLEAN_FRAME_MS = 32;
export const PRISMUX_SIGNATURE_SETTLE_REQUIRED_FRAMES = 2;
export const PRISMUX_SIGNATURE_SETTLE_MAX_WAIT_MS = 160;
export const PRISMUX_SIGNATURE_TOTAL_DURATION_MS = Math.round(
  (PRISMUX_SIGNATURE_WRITE_DURATION_SEC +
    PRISMUX_SIGNATURE_HOLD_DURATION_SEC +
    PRISMUX_SIGNATURE_CONVERGE_DELAY_SEC +
    PRISMUX_SIGNATURE_CONVERGE_DURATION_SEC) *
    1000,
);

type Vec2 = readonly [number, number];
type CubicSeg = readonly [Vec2, Vec2, Vec2, Vec2];

interface SampledPoint {
  x: number;
  y: number;
  tx: number;
  ty: number;
  s: number;
  hw: number;
}

interface StrokeSpec {
  readonly segs: ReadonlyArray<CubicSeg>;
  readonly start: number;
  readonly dur: number;
  readonly slices: number;
}

export interface SignatureFrame {
  readonly at: number;
  readonly d: string;
}

export interface SignatureGeometry {
  readonly w: number;
  readonly h: number;
  readonly end: number;
  readonly frames: ReadonlyArray<SignatureFrame>;
}

export interface SignatureThemePalette {
  readonly isDark: boolean;
  readonly inkHex: string;
  readonly inkRgb: readonly [number, number, number];
  readonly backdropCss: string;
}

export interface BrandGlyphTargetRect {
  readonly letter: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
}

export interface MeasuredBrandTarget {
  readonly found: boolean;
  readonly wordmarkEl: HTMLElement | null;
  readonly iconEl: HTMLElement | null;
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly centerX: number;
    readonly centerY: number;
  };
  readonly glyphRects: ReadonlyArray<BrandGlyphTargetRect>;
  readonly typography: {
    readonly fontFamily: string;
    readonly fontSize: string;
    readonly fontWeight: string;
    readonly letterSpacing: string;
    readonly lineHeight: string;
    readonly color: string;
    readonly textShadow: string;
  };
}

export interface MountSignatureSplashOptions {
  /** 若冷启动已开始书写，传入冷启动时间戳以便无缝续播 */
  readonly resumeStartedAtMs?: number | null | undefined;
  /** 可选覆盖总时长倍率（默认 1） */
  readonly speed?: number | undefined;
  /** 是否处于减少动态效果模式 */
  readonly reducedMotion?: boolean | undefined;
  /** 当遮罩开始淡出、即将露出主界面时回调（用于提前解除 #root 冻结） */
  readonly onBeforeRevealWorkbench?: (() => void) | undefined;
  /** 全流程（含汇聚与无缝交接）彻底完成后回调 */
  readonly onComplete?: (() => void) | undefined;
}

export interface SignatureSplashController {
  readonly stop: (options?: { readonly restoreBrand?: boolean }) => void;
  readonly fastSkip: (fadeMs?: number) => void;
}

const SIGNATURE_SPECS: ReadonlyArray<StrokeSpec> = [
  {
    segs: [
      [
        [205, 138],
        [192, 200],
        [164, 305],
        [134, 392],
      ],
      [
        [134, 392],
        [118, 434],
        [86, 444],
        [72, 422],
      ],
    ],
    start: 0.0,
    dur: 0.34,
    slices: 12,
  },
  {
    segs: [
      [
        [108, 198],
        [148, 136],
        [240, 102],
        [326, 114],
      ],
      [
        [326, 114],
        [398, 124],
        [412, 198],
        [348, 250],
      ],
      [
        [348, 250],
        [292, 294],
        [202, 292],
        [164, 272],
      ],
    ],
    start: 0.38,
    dur: 0.44,
    slices: 16,
  },
  {
    segs: [
      [
        [305, 360],
        [346, 330],
        [386, 278],
        [404, 252],
      ],
      [
        [404, 252],
        [418, 258],
        [434, 260],
        [450, 256],
      ],
      [
        [450, 256],
        [442, 304],
        [438, 354],
        [452, 376],
      ],
      [
        [452, 376],
        [464, 392],
        [488, 368],
        [516, 326],
      ],
      [
        [516, 326],
        [534, 298],
        [546, 274],
        [554, 256],
      ],
      [
        [554, 256],
        [544, 306],
        [538, 356],
        [552, 378],
      ],
      [
        [552, 378],
        [566, 392],
        [596, 364],
        [628, 314],
      ],
      [
        [628, 314],
        [648, 282],
        [662, 256],
        [670, 244],
      ],
      [
        [670, 244],
        [692, 274],
        [708, 324],
        [684, 366],
      ],
      [
        [684, 366],
        [662, 394],
        [620, 392],
        [608, 366],
      ],
      [
        [608, 366],
        [642, 356],
        [698, 344],
        [744, 302],
      ],
      [
        [744, 302],
        [766, 280],
        [782, 254],
        [790, 248],
      ],
      [
        [790, 248],
        [782, 298],
        [774, 348],
        [774, 378],
      ],
      [
        [774, 378],
        [792, 316],
        [826, 254],
        [858, 252],
      ],
      [
        [858, 252],
        [872, 252],
        [856, 320],
        [848, 378],
      ],
      [
        [848, 378],
        [868, 314],
        [904, 252],
        [936, 252],
      ],
      [
        [936, 252],
        [952, 254],
        [934, 324],
        [938, 372],
      ],
      [
        [938, 372],
        [944, 390],
        [974, 374],
        [1006, 322],
      ],
      [
        [1006, 322],
        [1024, 292],
        [1036, 266],
        [1042, 254],
      ],
      [
        [1042, 254],
        [1030, 314],
        [1028, 368],
        [1046, 384],
      ],
      [
        [1046, 384],
        [1068, 396],
        [1106, 344],
        [1132, 256],
      ],
      [
        [1132, 256],
        [1120, 318],
        [1118, 366],
        [1136, 382],
      ],
      [
        [1136, 382],
        [1156, 394],
        [1188, 356],
        [1214, 308],
      ],
      [
        [1214, 308],
        [1234, 272],
        [1252, 254],
        [1268, 256],
      ],
      [
        [1268, 256],
        [1292, 262],
        [1316, 346],
        [1346, 378],
      ],
      [
        [1346, 378],
        [1372, 398],
        [1422, 358],
        [1468, 298],
      ],
    ],
    start: 0.88,
    dur: 1.42,
    slices: 54,
  },
  {
    segs: [
      [
        [1378, 254],
        [1328, 302],
        [1274, 358],
        [1222, 412],
      ],
    ],
    start: 2.38,
    dur: 0.18,
    slices: 8,
  },
  {
    segs: [
      [
        [566, 178],
        [574, 186],
        [580, 198],
        [574, 210],
      ],
    ],
    start: 2.62,
    dur: 0.13,
    slices: 4,
  },
];

// 依次对应 P, r, i, s, m, u, x 在 viewBox (1520×560) 内的归一化起飞锚点
const SIGNATURE_LETTER_ANCHORS_UV: ReadonlyArray<readonly [number, number]> = [
  [0.16, 0.48],
  [0.3, 0.56],
  [0.37, 0.52],
  [0.44, 0.57],
  [0.57, 0.56],
  [0.72, 0.57],
  [0.86, 0.56],
];

let cachedSignatureGeometry: SignatureGeometry | null = null;
let cachedRibbonPath2Ds: ReadonlyArray<Path2D> | null = null;

function getCachedRibbonPath2Ds(frames: ReadonlyArray<SignatureFrame>): ReadonlyArray<Path2D> {
  if (cachedRibbonPath2Ds && cachedRibbonPath2Ds.length === frames.length) {
    return cachedRibbonPath2Ds;
  }
  const built: Path2D[] = [];
  for (const frame of frames) {
    if (frame.d) {
      built.push(new Path2D(frame.d));
    }
  }
  cachedRibbonPath2Ds = built;
  return built;
}

function evalCubic(p0: Vec2, c1: Vec2, c2: Vec2, p1: Vec2, t: number): SampledPoint {
  const u = 1 - t;
  const x = u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0];
  const y = u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1];
  const dx =
    3 * u * u * (c1[0] - p0[0]) + 6 * u * t * (c2[0] - c1[0]) + 3 * t * t * (p1[0] - c2[0]);
  const dy =
    3 * u * u * (c1[1] - p0[1]) + 6 * u * t * (c2[1] - c1[1]) + 3 * t * t * (p1[1] - c2[1]);
  const len = Math.hypot(dx, dy) || 1;
  return { x, y, tx: dx / len, ty: dy / len, s: 0, hw: 2 };
}

function sampleStroke(segments: ReadonlyArray<CubicSeg>, stepPx = 4): SampledPoint[] {
  const raw: SampledPoint[] = [];
  for (const [p0, c1, c2, p1] of segments) {
    const approxLen =
      Math.hypot(c1[0] - p0[0], c1[1] - p0[1]) +
      Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) +
      Math.hypot(p1[0] - c2[0], p1[1] - c2[1]);
    const steps = Math.max(10, Math.ceil(approxLen / stepPx));
    for (let i = 0; i <= steps; i++) {
      if (i === 0 && raw.length > 0) continue;
      raw.push(evalCubic(p0, c1, c2, p1, i / steps));
    }
  }
  let acc = 0;
  if (raw.length > 0) {
    raw[0]!.s = 0;
  }
  for (let i = 1; i < raw.length; i++) {
    const cur = raw[i]!;
    const prev = raw[i - 1]!;
    acc += Math.hypot(cur.x - prev.x, cur.y - prev.y);
    cur.s = acc;
  }
  const total = acc || 1;
  const ax = Math.cos(-0.62);
  const ay = Math.sin(-0.62);
  for (const pt of raw) {
    const down = Math.max(0, Math.min(1, (pt.ty + 0.35) / 1.35));
    const nibCross = Math.abs(pt.tx * ay - pt.ty * ax);
    const taper = Math.pow(Math.min(1, pt.s / 16, (total - pt.s) / 22), 0.65);
    const base = 2.6 + 5.2 * (0.65 * down + 0.35 * nibCross);
    pt.hw = Math.max(1.2, base * (0.28 + 0.72 * taper));
  }
  return raw;
}

function buildRibbonPath(
  pts: ReadonlyArray<SampledPoint>,
  startIdx: number,
  endIdx: number,
): string {
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  for (let i = startIdx; i <= endIdx; i++) {
    const p = pts[i]!;
    left.push([p.x + -p.ty * p.hw, p.y + p.tx * p.hw]);
    right.push([p.x - -p.ty * p.hw, p.y - p.tx * p.hw]);
  }
  if (left.length < 2) return "";
  const fmt = (p: Vec2) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  let d = `M${fmt(left[0]!)}`;
  for (let i = 1; i < left.length; i++) {
    d += `L${fmt(left[i]!)}`;
  }
  const lastP = pts[endIdx]!;
  const firstP = pts[startIdx]!;
  d += `Q${(lastP.x + lastP.tx * lastP.hw * 0.7).toFixed(1)} ${(lastP.y + lastP.ty * lastP.hw * 0.7).toFixed(1)} ${fmt(right[right.length - 1]!)}`;
  for (let i = right.length - 2; i >= 0; i--) {
    d += `L${fmt(right[i]!)}`;
  }
  d += `Q${(firstP.x - firstP.tx * firstP.hw * 0.7).toFixed(1)} ${(firstP.y - firstP.ty * firstP.hw * 0.7).toFixed(1)} ${fmt(left[0]!)}Z`;
  return d;
}

/**
 * 构建并缓存 `Prismux` 94 帧可变笔锋丝带签名几何数据。
 */
export function getPrismuxSignatureGeometry(): SignatureGeometry {
  if (cachedSignatureGeometry) {
    return cachedSignatureGeometry;
  }
  const winCache =
    typeof window !== "undefined"
      ? (window as unknown as { __pmxSigGeoCache?: SignatureGeometry }).__pmxSigGeoCache
      : undefined;
  if (winCache && Array.isArray(winCache.frames) && winCache.frames.length > 0) {
    cachedSignatureGeometry = winCache;
    return cachedSignatureGeometry;
  }
  const frames: SignatureFrame[] = [];
  for (const spec of SIGNATURE_SPECS) {
    const pts = sampleStroke(spec.segs, 4);
    for (let k = 0; k < spec.slices; k++) {
      const i0 = Math.max(0, Math.floor((k / spec.slices) * (pts.length - 1)) - 1);
      const i1 = Math.min(pts.length - 1, Math.ceil(((k + 1) / spec.slices) * (pts.length - 1)));
      if (i1 > i0) {
        frames.push({
          at: Number((spec.start + (k / spec.slices) * spec.dur).toFixed(3)),
          d: buildRibbonPath(pts, i0, i1),
        });
      }
    }
  }
  cachedSignatureGeometry = { w: 1520, h: 560, end: 2.75, frames };
  return cachedSignatureGeometry;
}

/**
 * 解析当前明暗模式下的签名墨色与底色配置。
 */
export function resolveSignatureIntroPalette(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): SignatureThemePalette {
  const isDark = doc?.documentElement?.classList?.contains("dark") ?? true;
  if (isDark) {
    return {
      isDark: true,
      inkHex: "#f2f5fc",
      inkRgb: [242 / 255, 245 / 255, 252 / 255],
      backdropCss: "#090c14",
    };
  }
  return {
    isDark: false,
    inkHex: "#171614",
    inkRgb: [23 / 255, 22 / 255, 20 / 255],
    backdropCss: "#f3f1ec",
  };
}

/**
 * 控制主界面左上角品牌区在极简开屏汇聚期间的隐藏与图标显影状态。
 */
export function setBootBrandPendingState(
  pending: boolean,
  iconReady = false,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  const dataset = doc?.documentElement?.dataset;
  if (!dataset) return;
  if (pending) {
    dataset.pmxBootBrandPending = "1";
    if (iconReady) {
      dataset.pmxBootBrandIconReady = "1";
    } else {
      delete dataset.pmxBootBrandIconReady;
    }
  } else {
    delete dataset.pmxBootBrandPending;
    delete dataset.pmxBootBrandIconReady;
  }
}

function isRectVisible(rect: DOMRect | undefined): rect is DOMRect {
  if (!rect) return false;
  return (
    Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 2 && rect.height > 2
  );
}

/**
 * 测量主界面左上角可见的 `Prismux` logo 文案与逐字符屏幕坐标，以及真实渲染字体与文字色。
 */
export function measureTopLeftBrandTarget(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): MeasuredBrandTarget {
  const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
  const fallbackLeft = 42;
  const fallbackTop = 15;
  const fallbackWidth = 56;
  const fallbackHeight = 18;
  const palette = resolveSignatureIntroPalette(doc);

  const fallbackGlyphs: BrandGlyphTargetRect[] = PRISMUX_SIGNATURE_LETTERS.map((letter, idx) => {
    const step = fallbackWidth / PRISMUX_SIGNATURE_LETTERS.length;
    const left = fallbackLeft + idx * step;
    return {
      letter,
      left,
      top: fallbackTop,
      width: step,
      height: fallbackHeight,
      centerX: left + step * 0.5,
      centerY: fallbackTop + fallbackHeight * 0.5,
    };
  });

  const fallbackResult: MeasuredBrandTarget = {
    found: false,
    wordmarkEl: null,
    iconEl: null,
    rect: {
      left: fallbackLeft,
      top: fallbackTop,
      width: fallbackWidth,
      height: fallbackHeight,
      centerX: fallbackLeft + fallbackWidth * 0.5,
      centerY: fallbackTop + fallbackHeight * 0.5,
    },
    glyphRects: fallbackGlyphs,
    typography: {
      fontFamily:
        '"Inter", "Plus Jakarta Sans", "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
      fontSize: "14px",
      fontWeight: "600",
      letterSpacing: "-0.025em",
      lineHeight: "20px",
      color: palette.inkHex,
      textShadow: "none",
    },
  };

  if (!doc || typeof doc.querySelectorAll !== "function") {
    return fallbackResult;
  }

  const candidates = Array.from(
    doc.querySelectorAll<HTMLElement>('[data-pmx-brand-wordmark="true"]'),
  );
  let chosen: HTMLElement | null = null;
  let chosenRect: DOMRect | null = null;

  for (const el of candidates) {
    const rect = el.getBoundingClientRect?.();
    if (!isRectVisible(rect)) continue;
    // 跳过屏幕外或被隐藏容器折叠掉的副本
    if (rect.right <= 0 || rect.left >= vw || rect.bottom <= 0) continue;
    const style = typeof window !== "undefined" ? window.getComputedStyle?.(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) continue;
    chosen = el;
    chosenRect = rect;
    break;
  }

  if (!chosen || !chosenRect) {
    return fallbackResult;
  }

  const brandWrap = chosen.closest?.('[data-pmx-brand-mark="true"]');
  const iconEl =
    brandWrap?.querySelector?.<HTMLElement>('[data-pmx-brand-logo-icon="true"]') ?? null;

  const computed = typeof window !== "undefined" ? window.getComputedStyle?.(chosen) : null;
  const typography = {
    fontFamily: computed?.fontFamily || fallbackResult.typography.fontFamily,
    fontSize: computed?.fontSize || fallbackResult.typography.fontSize,
    fontWeight: computed?.fontWeight || fallbackResult.typography.fontWeight,
    letterSpacing: computed?.letterSpacing || fallbackResult.typography.letterSpacing,
    lineHeight: computed?.lineHeight || fallbackResult.typography.lineHeight,
    color: computed?.color || fallbackResult.typography.color,
    textShadow: computed?.textShadow || "none",
  };

  // 使用 Range API 逐字符测量真实屏幕坐标，确保每个字母像素级精准落位
  const glyphRects: BrandGlyphTargetRect[] = [];
  let textNode: Text | null = null;
  for (const child of Array.from(chosen.childNodes)) {
    if (child.nodeType === 3 && (child.textContent ?? "").includes("Prismux")) {
      textNode = child as Text;
      break;
    }
  }

  let rangeMeasured = false;
  if (textNode && typeof doc.createRange === "function") {
    const rawText = textNode.textContent ?? "";
    const baseOffset = rawText.indexOf("Prismux");
    if (baseOffset >= 0) {
      const measured: BrandGlyphTargetRect[] = [];
      let allValid = true;
      for (let i = 0; i < PRISMUX_SIGNATURE_LETTERS.length; i++) {
        try {
          const range = doc.createRange();
          range.setStart(textNode, baseOffset + i);
          range.setEnd(textNode, baseOffset + i + 1);
          const r = range.getBoundingClientRect?.();
          if (isRectVisible(r)) {
            measured.push({
              letter: PRISMUX_SIGNATURE_LETTERS[i]!,
              left: r.left,
              top: r.top,
              width: r.width,
              height: r.height,
              centerX: r.left + r.width * 0.5,
              centerY: r.top + r.height * 0.5,
            });
          } else {
            allValid = false;
            break;
          }
        } catch {
          allValid = false;
          break;
        }
      }
      if (allValid && measured.length === PRISMUX_SIGNATURE_LETTERS.length) {
        glyphRects.push(...measured);
        rangeMeasured = true;
      }
    }
  }

  if (!rangeMeasured) {
    // 按字符视觉字宽权重进行几何兜底分布
    const weights = [1.12, 0.72, 0.52, 0.92, 1.44, 1.02, 0.96];
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let cursorX = chosenRect.left;
    for (let i = 0; i < PRISMUX_SIGNATURE_LETTERS.length; i++) {
      const w = (chosenRect.width * weights[i]!) / totalWeight;
      glyphRects.push({
        letter: PRISMUX_SIGNATURE_LETTERS[i]!,
        left: cursorX,
        top: chosenRect.top,
        width: w,
        height: chosenRect.height,
        centerX: cursorX + w * 0.5,
        centerY: chosenRect.top + chosenRect.height * 0.5,
      });
      cursorX += w;
    }
  }

  return {
    found: true,
    wordmarkEl: chosen,
    iconEl,
    rect: {
      left: chosenRect.left,
      top: chosenRect.top,
      width: chosenRect.width,
      height: chosenRect.height,
      centerX: chosenRect.left + chosenRect.width * 0.5,
      centerY: chosenRect.top + chosenRect.height * 0.5,
    },
    glyphRects,
    typography,
  };
}

const SMOKE_TEX_WIDTH = 512;
const SMOKE_TEX_HEIGHT = 256;
const SMOKE_RENDER_SCALE = 0.5;
const SMOKE_MAX_RENDER_WIDTH = 640;
const SMOKE_MAX_RENDER_HEIGHT = 360;

interface SmokeRenderer {
  capture: (svgEl: SVGSVGElement, frames: ReadonlyArray<SignatureFrame>) => boolean;
  setInk: (rgb: readonly [number, number, number]) => void;
  setTargetUv: (u: number, v: number) => void;
  render: (t: number, gather: number) => void;
  destroy: () => void;
}

function inkRgbToCss(rgb: readonly [number, number, number]): string {
  const r = Math.max(0, Math.min(255, Math.round((rgb[0] ?? 1) * 255)));
  const g = Math.max(0, Math.min(255, Math.round((rgb[1] ?? 1) * 255)));
  const b = Math.max(0, Math.min(255, Math.round((rgb[2] ?? 1) * 255)));
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * 零 WebGL 冷编译的 4 级硬件双线性降采样柔雾 Canvas2D 引擎：
 * - 彻底消灭 Windows Electron ANGLE/D3D11 冷启动编译 GLSL 着色器的 50~300ms 同步卡顿；
 * - 预烘烤 512×256 -> 160×80 -> 64×32 -> 24×12 四级柔雾金字塔总耗时 < 2ms；
 * - 每帧仅在 <= 640×360 画布上混合绘制 3-4 层预模糊纹理，帧耗时 < 0.4ms，60/120 FPS 丝滑无抖动。
 */
function createSignatureSmokeRenderer(
  canvas: HTMLCanvasElement,
  stageEl: HTMLElement,
  initialInk: readonly [number, number, number],
): SmokeRenderer | null {
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d", { alpha: true });
  } catch {
    ctx = null;
  }
  if (!ctx) return null;

  let curW = 0;
  let curH = 0;
  let destroyed = false;
  let inkCss = inkRgbToCss(initialInk);
  let targetU = 0.08;
  let targetV = 0.94;
  let pyramid: HTMLCanvasElement[] = [];

  const clearPyramid = () => {
    for (const level of pyramid) {
      level.width = 0;
      level.height = 0;
    }
    pyramid = [];
  };

  const setViewportForStage = (stageWidth: number, stageHeight: number) => {
    if (destroyed) return;
    const scale = Math.min(
      SMOKE_RENDER_SCALE,
      SMOKE_MAX_RENDER_WIDTH / Math.max(1, stageWidth),
      SMOKE_MAX_RENDER_HEIGHT / Math.max(1, stageHeight),
    );
    const w = Math.max(2, Math.round(stageWidth * scale));
    const h = Math.max(2, Math.round(stageHeight * scale));
    if (w === curW && h === curH) return;
    curW = w;
    curH = h;
    canvas.width = w;
    canvas.height = h;
  };

  const buildPyramidFromBase = (base: HTMLCanvasElement): HTMLCanvasElement[] => {
    // 一次性离屏预烘烤轻量化高分辨柔雾金字塔（像素工作量降低 ~60%，零每帧滤镜、零马赛克颗粒噪点）：
    // 禁止把细笔画无滤镜降采样至 64×32 / 24×12 再放大，避免 Nyquist 混叠产生串珠状色块。
    const specs: ReadonlyArray<readonly [number, number, number]> = [
      [384, 192, 3.5],
      [256, 128, 8],
      [192, 96, 13],
    ];
    const levels: HTMLCanvasElement[] = [base];
    for (const [lw, lh, blurPx] of specs) {
      const next = document.createElement("canvas");
      next.width = lw;
      next.height = lh;
      const nctx = next.getContext("2d");
      if (nctx) {
        nctx.imageSmoothingEnabled = true;
        nctx.imageSmoothingQuality = "high";
        const supportsFilter = typeof nctx.filter === "string";
        if (supportsFilter) {
          nctx.filter = `blur(${blurPx}px)`;
        }
        nctx.drawImage(base, 0, 0, lw, lh);
        if (supportsFilter) {
          nctx.filter = "none";
        }
      }
      levels.push(next);
    }
    return levels;
  };

  return {
    capture(svgEl, frames) {
      if (!ctx || destroyed || typeof Path2D !== "function") return false;
      const sr = stageEl.getBoundingClientRect();
      const r = svgEl.getBoundingClientRect();
      if (sr.width < 2 || sr.height < 2 || r.width < 2 || r.height < 2) return false;

      setViewportForStage(sr.width, sr.height);
      clearPyramid();

      const base = document.createElement("canvas");
      base.width = SMOKE_TEX_WIDTH;
      base.height = SMOKE_TEX_HEIGHT;
      const bctx = base.getContext("2d");
      if (!bctx) return false;

      const vb = svgEl.viewBox?.baseVal;
      const vbWidth = vb && vb.width > 0 ? vb.width : 1520;
      const vbX = vb ? vb.x : 0;
      const vbY = vb ? vb.y : 0;
      const ratio = r.width / vbWidth;

      bctx.scale(base.width / sr.width, base.height / sr.height);
      bctx.translate(r.left - sr.left - vbX * ratio, r.top - sr.top - vbY * ratio);
      bctx.scale(ratio, ratio);
      bctx.fillStyle = inkCss;
      bctx.strokeStyle = inkCss;
      bctx.lineWidth = 1.6;
      bctx.lineJoin = "round";
      const paths = getCachedRibbonPath2Ds(frames);
      for (const ribbonPath of paths) {
        bctx.fill(ribbonPath);
        bctx.stroke(ribbonPath);
      }

      pyramid = buildPyramidFromBase(base);
      return true;
    },
    setInk(rgb) {
      inkCss = inkRgbToCss(rgb);
      if (destroyed || pyramid.length === 0) return;
      for (const level of pyramid) {
        const lctx = level.getContext("2d");
        if (!lctx) continue;
        lctx.save();
        lctx.globalCompositeOperation = "source-in";
        lctx.fillStyle = inkCss;
        lctx.fillRect(0, 0, level.width, level.height);
        lctx.restore();
      }
    },
    setTargetUv(u, v) {
      targetU = u;
      targetV = v;
    },
    render(t, gather) {
      if (!ctx || destroyed || pyramid.length < 4 || curW < 2 || curH < 2) return;
      const clampedT = clamp01(t);
      const clampedG = clamp01(gather);
      const easeT = easeOutCubic(clampedT);
      const easeG = easeInOutCubic(clampedG);

      ctx.clearRect(0, 0, curW, curH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      // 屏幕坐标下向左上角目标的牵引偏移（targetV 为 WebGL 底部起点，转为顶部起点 y）
      const destX = (targetU - 0.5) * curW;
      const destY = (1 - targetV - 0.5) * curH;
      const masterFade = Math.max(0, 1 - Math.pow(clampedT, 1.85) * 1.06);
      if (masterFade <= 0.002) return;

      const drawLayer = (
        level: HTMLCanvasElement,
        alpha: number,
        scaleX: number,
        scaleY: number,
        dx: number,
        dy: number,
      ) => {
        if (alpha <= 0.004) return;
        ctx!.save();
        ctx!.globalAlpha = Math.min(1, alpha * masterFade);
        ctx!.translate(curW * 0.5 + dx, curH * 0.5 + dy);
        ctx!.scale(scaleX, scaleY);
        ctx!.drawImage(level, -curW * 0.5, -curH * 0.5, curW, curH);
        ctx!.restore();
      };

      // 层 0：与 SVG 能量守恒交叉淡入（t=0 时从 0 柔和接棒，杜绝 t=0 双重叠加闪烁），再快速化入轻雾
      const sharpIn = clamp01(clampedT / 0.14);
      const sharpOut = Math.max(0, 1 - Math.max(0, clampedT - 0.08) / 0.28);
      const sharpAlpha = sharpIn * sharpOut * 0.92;
      drawLayer(pyramid[0]!, sharpAlpha, 1 + 0.016 * easeT, 1 + 0.016 * easeT, 0, -4 * easeT);

      // 层 1：丝滑内层柔雾抬升扩散
      const softAlpha =
        clampedT < 0.22
          ? (clampedT / 0.22) * 0.88
          : Math.max(0, 0.88 * (1 - (clampedT - 0.22) / 0.54));
      drawLayer(
        pyramid[1]!,
        softAlpha,
        1 + 0.045 * easeT - 0.16 * easeG,
        1 + 0.055 * easeT - 0.16 * easeG,
        destX * 0.24 * easeG - 4 * Math.sin(clampedT * 3.1),
        destY * 0.24 * easeG - 12 * easeT,
      );

      // 层 2：中层柔云随气流牵引向左上角汇聚
      const midAlpha =
        clampedT < 0.3
          ? (clampedT / 0.3) * 0.78
          : Math.max(0, 0.78 * (1 - (clampedT - 0.3) / 0.62));
      drawLayer(
        pyramid[2]!,
        midAlpha,
        1 + 0.09 * easeT - 0.3 * easeG,
        1 + 0.11 * easeT - 0.28 * easeG,
        destX * 0.44 * easeG + 5 * Math.sin(clampedT * 3.8 + 0.8),
        destY * 0.44 * easeG - 18 * easeT,
      );

      // 层 3：广域薄烟轻盈弥散收尾
      const wideAlpha =
        clampedT < 0.38
          ? (clampedT / 0.38) * 0.52
          : Math.max(0, 0.52 * (1 - (clampedT - 0.38) / 0.62));
      drawLayer(
        pyramid[3]!,
        wideAlpha,
        1 + 0.14 * easeT - 0.38 * easeG,
        1 + 0.18 * easeT - 0.34 * easeG,
        destX * 0.6 * easeG,
        destY * 0.6 * easeG - 22 * easeT,
      );
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearPyramid();
      ctx = null;
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  return 1 - Math.pow(1 - u, 3);
}

function easeInOutCubic(t: number): number {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function easeOutQuart(t: number): number {
  const u = clamp01(t);
  return 1 - Math.pow(1 - u, 4);
}

interface ConvergingGlyphState {
  readonly el: HTMLSpanElement;
  readonly startX: number;
  readonly startY: number;
  readonly ctrlX: number;
  readonly ctrlY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly delayFrac: number;
  readonly startScale: number;
  readonly startRotDeg: number;
  readonly targetFound: boolean;
}

const CONVERGE_WAAPI_SAMPLES = 16;

function evaluateConvergeGlyphFrame(
  g: ConvergingGlyphState,
  localP: number,
): { readonly transform: string; readonly opacity: string } {
  const clamped = clamp01(localP);
  const posT = easeOutQuart(clamped);
  const inv = 1 - posT;
  const x = inv * inv * g.startX + 2 * inv * posT * g.ctrlX + posT * posT * g.targetX;
  const y = inv * inv * g.startY + 2 * inv * posT * g.ctrlY + posT * posT * g.targetY;
  const scale = g.startScale + (1 - g.startScale) * easeOutCubic(clamped);
  const rot = g.startRotDeg * (1 - easeOutCubic(clamped));

  let alpha: number;
  if (g.targetFound) {
    alpha =
      clamped < 0.34
        ? easeOutCubic(clamped / 0.34) * 0.92
        : 0.92 + 0.08 * ((clamped - 0.34) / 0.66);
  } else {
    const fadeIn = clamp01(clamped / 0.24);
    const fadeOut = 1 - clamp01((clamped - 0.65) / 0.35);
    alpha = fadeIn * fadeOut * 0.85;
  }

  return {
    opacity: alpha.toFixed(3),
    transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)}) rotate(${rot.toFixed(2)}deg)`,
  };
}

function buildConvergeGlyphKeyframes(g: ConvergingGlyphState): Keyframe[] {
  const frames: Keyframe[] = [];
  for (let i = 0; i <= CONVERGE_WAAPI_SAMPLES; i++) {
    const t = i / CONVERGE_WAAPI_SAMPLES;
    const sample = evaluateConvergeGlyphFrame(g, t);
    frames.push({
      offset: t,
      transform: sample.transform,
      opacity: Number(sample.opacity),
    });
  }
  return frames;
}

/**
 * 挂载并运行 Prismux 新极简签名-烟雾-汇聚开屏动效。
 * 支持从冷启动 `index.html` DOM 无缝接管，也支持设置页一键完整重播预览。
 */
export function mountMinimalSignatureSplash(
  overlayEl: HTMLElement,
  options: MountSignatureSplashOptions = {},
): SignatureSplashController {
  const doc = overlayEl.ownerDocument ?? document;
  const sigGeometry = getPrismuxSignatureGeometry();
  const speed = options.speed && options.speed > 0 ? options.speed : 1;
  const reducedMotion = Boolean(options.reducedMotion);

  let stopped = false;
  let rafId = 0;
  let handoffTimer: ReturnType<typeof setTimeout> | null = null;
  let skipTimer: ReturnType<typeof setTimeout> | null = null;
  let themeObserver: MutationObserver | null = null;
  let smokeRenderer: SmokeRenderer | null = null;
  let convergeAnimations: Animation[] = [];
  let usingWaapiConverge = false;

  // 确保舞台子节点就绪（优先复用冷启动 DOM 避免重启闪烁）
  let backdropEl = overlayEl.querySelector<HTMLElement>('[data-pmx-sig-backdrop="true"]');
  if (!backdropEl) {
    backdropEl = doc.createElement("div");
    backdropEl.className = "pmx-sig-backdrop";
    backdropEl.dataset.pmxSigBackdrop = "true";
    backdropEl.setAttribute("aria-hidden", "true");
    overlayEl.prepend(backdropEl);
  }

  let grainEl = overlayEl.querySelector<HTMLElement>('[data-pmx-sig-grain="true"]');
  if (!grainEl) {
    grainEl = doc.createElement("div");
    grainEl.className = "pmx-sig-grain";
    grainEl.dataset.pmxSigGrain = "true";
    grainEl.setAttribute("aria-hidden", "true");
    backdropEl.appendChild(grainEl);
  }

  let stageEl = overlayEl.querySelector<HTMLElement>('[data-pmx-sig-stage="true"]');
  if (!stageEl) {
    stageEl = doc.createElement("div");
    stageEl.className = "pmx-sig-stage";
    stageEl.dataset.pmxSigStage = "true";
    overlayEl.appendChild(stageEl);
  }

  let svgEl = stageEl.querySelector<SVGSVGElement>('[data-pmx-sig-svg="true"]');
  if (!svgEl) {
    svgEl = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    svgEl.setAttribute("class", "pmx-sig-svg");
    svgEl.setAttribute("data-pmx-sig-svg", "true");
    svgEl.setAttribute("aria-hidden", "true");
    stageEl.appendChild(svgEl);
  }
  svgEl.setAttribute("viewBox", `0 0 ${sigGeometry.w} ${sigGeometry.h}`);

  let pathEls = Array.from(svgEl.querySelectorAll<SVGPathElement>("path"));
  if (pathEls.length !== sigGeometry.frames.length) {
    svgEl.innerHTML = "";
    const frag =
      typeof doc.createDocumentFragment === "function" ? doc.createDocumentFragment() : null;
    pathEls = sigGeometry.frames.map((frame) => {
      const p = doc.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", frame.d);
      p.style.opacity = reducedMotion ? "1" : "0";
      if (frag) {
        frag.appendChild(p);
      } else {
        svgEl!.appendChild(p);
      }
      return p;
    });
    if (frag) {
      svgEl.appendChild(frag);
    }
  }

  let smokeCanvas = overlayEl.querySelector<HTMLCanvasElement>('[data-pmx-sig-smoke="true"]');
  if (!smokeCanvas) {
    smokeCanvas = doc.createElement("canvas");
    smokeCanvas.className = "pmx-sig-smoke";
    smokeCanvas.dataset.pmxSigSmoke = "true";
    smokeCanvas.setAttribute("aria-hidden", "true");
    overlayEl.appendChild(smokeCanvas);
  }

  let convergeLayer = overlayEl.querySelector<HTMLElement>('[data-pmx-sig-converge="true"]');
  if (!convergeLayer) {
    convergeLayer = doc.createElement("div");
    convergeLayer.className = "pmx-sig-converge-layer";
    convergeLayer.dataset.pmxSigConverge = "true";
    convergeLayer.setAttribute("aria-hidden", "true");
    overlayEl.appendChild(convergeLayer);
  }
  convergeLayer.innerHTML = "";

  const cubeCornerEl = overlayEl.querySelector<HTMLElement>('[data-pmx-boot-cube-corner="true"]');
  const skipHintEl = overlayEl.querySelector<HTMLElement>('[data-pmx-sig-skip-hint="true"]');

  let palette = resolveSignatureIntroPalette(doc);
  let smokeRendererInitAttempted = false;
  let smokeTexturePrewarmed = false;

  const ensureSmokeRenderer = (): SmokeRenderer | null => {
    if (reducedMotion || stopped) return null;
    if (!smokeRendererInitAttempted) {
      smokeRendererInitAttempted = true;
      smokeRenderer = createSignatureSmokeRenderer(smokeCanvas!, overlayEl, palette.inkRgb);
    }
    return smokeRenderer;
  };

  if (typeof MutationObserver === "function" && doc.documentElement) {
    themeObserver = new MutationObserver(() => {
      palette = resolveSignatureIntroPalette(doc);
      smokeRenderer?.setInk(palette.inkRgb);
    });
    themeObserver.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  const cleanupTimers = () => {
    if (rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (handoffTimer !== null) {
      clearTimeout(handoffTimer);
      handoffTimer = null;
    }
    if (skipTimer !== null) {
      clearTimeout(skipTimer);
      skipTimer = null;
    }
    if (convergeAnimations.length > 0) {
      for (const anim of convergeAnimations) {
        try {
          anim.cancel();
        } catch {}
      }
      convergeAnimations = [];
    }
  };

  const stop = (stopOpts: { readonly restoreBrand?: boolean } = {}) => {
    if (stopped) return;
    stopped = true;
    cleanupTimers();
    themeObserver?.disconnect();
    themeObserver = null;
    smokeRenderer?.destroy();
    smokeRenderer = null;
    if (stopOpts.restoreBrand !== false) {
      setBootBrandPendingState(false, false, doc);
    }
  };

  const finishAll = () => {
    if (stopped) return;
    setBootBrandPendingState(false, false, doc);
    stop({ restoreBrand: true });
    options.onComplete?.();
  };

  // 减少动态效果模式：静态展示完整签名 → 极速柔和淡出
  if (reducedMotion) {
    for (const p of pathEls) {
      p.style.animation = "";
      p.style.opacity = "1";
    }
    setBootBrandPendingState(false, false, doc);
    overlayEl.dataset.pmxSigPhase = "reduced";
    options.onBeforeRevealWorkbench?.();
    handoffTimer = setTimeout(() => {
      handoffTimer = null;
      if (stopped) return;
      overlayEl.classList.add("pmx-boot-splash-leaving");
      skipTimer = setTimeout(() => {
        skipTimer = null;
        finishAll();
      }, 140);
    }, 180);
    return {
      stop,
      fastSkip() {
        finishAll();
      },
    };
  }

  // 进入全流程前锁定左上角真实品牌文案为隐藏态，待烟雾汇聚过来再接棒显露
  setBootBrandPendingState(true, false, doc);
  overlayEl.dataset.pmxSigPhase = "writing";

  const writeDur = PRISMUX_SIGNATURE_WRITE_DURATION_SEC;
  const kScale = writeDur / sigGeometry.end;
  const liftAt = writeDur + PRISMUX_SIGNATURE_HOLD_DURATION_SEC;
  const smokeDur = PRISMUX_SIGNATURE_SMOKE_DURATION_SEC;
  const backdropFadeStart = liftAt + PRISMUX_SIGNATURE_BACKDROP_FADE_DELAY_SEC;
  const backdropFadeDur = PRISMUX_SIGNATURE_BACKDROP_FADE_DURATION_SEC;
  const convergeStart = liftAt + PRISMUX_SIGNATURE_CONVERGE_DELAY_SEC;
  const convergeDur = PRISMUX_SIGNATURE_CONVERGE_DURATION_SEC;
  const handoffAt = convergeStart + convergeDur;

  // 若冷启动 CSS 笔画仍处于挂起等待可见态，在接管首帧立即同步释放起笔并重置 t=0，保证从第一笔 P 完整呈现
  const wasColdInkPaused = svgEl.dataset?.pmxSigInkState === "paused";
  if (wasColdInkPaused && svgEl.dataset) {
    svgEl.dataset.pmxSigInkState = "playing";
    if (typeof window !== "undefined") {
      const startedAt = nowMs();
      (
        window as Window & { __pmxSigBootStartedAt?: number; __pmxBootSplashStartedAt?: number }
      ).__pmxSigBootStartedAt = startedAt;
      (
        window as Window & { __pmxSigBootStartedAt?: number; __pmxBootSplashStartedAt?: number }
      ).__pmxBootSplashStartedAt = startedAt;
    }
  }

  const initialElapsedSec =
    !wasColdInkPaused &&
    typeof options.resumeStartedAtMs === "number" &&
    Number.isFinite(options.resumeStartedAtMs)
      ? Math.min(liftAt - 0.08, Math.max(0, (nowMs() - options.resumeStartedAtMs) / 1000))
      : 0;

  let elapsedSec = initialElapsedSec;
  let lastTickMs: number | null = null;
  let prevRawTs: number | null = null;
  let settleStartedAtMs: number | null = null;
  let cleanFrameStreak = 0;
  let settleGateCleared = false;
  let frameTickCount = 0;
  let smokeCaptured = false;
  let smokeActive = false;
  let svgHidden = false;
  let skipHintHidden = false;
  let revealedWorkbench = false;
  let convergeInitialized = false;
  let iconRevealed = false;
  let brandHandedOff = false;
  let coldInkWaitStartedAtMs: number | null = null;
  let convergingGlyphs: ConvergingGlyphState[] = [];
  let cachedSvgRect: { left: number; top: number; width: number; height: number } | null = null;
  let cachedBrandTarget: ReturnType<typeof measureTopLeftBrandTarget> | null = null;
  const hasColdCssInk = pathEls.some(
    (p) => p.dataset?.pmxSigCssInk === "1" || Boolean(p.style.animation),
  );
  const isColdCssInkStillRunning = (): boolean => {
    if (!hasColdCssInk || pathEls.length === 0) return false;
    const lastPath = pathEls[pathEls.length - 1];
    if (!lastPath || typeof lastPath.getAnimations !== "function") return false;
    try {
      const anims = lastPath.getAnimations();
      return anims.some((a) => a.playState === "running");
    } catch {
      return false;
    }
  };
  const lastStrokeOpacities = new Float32Array(pathEls.length).fill(-1);

  const applyStrokeProgress = (sec: number) => {
    if (hasColdCssInk) return;
    const strokeFadeWindow = 0.085;
    for (let i = 0; i < pathEls.length; i++) {
      const prev = lastStrokeOpacities[i]!;
      const startAt = sigGeometry.frames[i]!.at * kScale;
      const p = clamp01((sec - startAt) / strokeFadeWindow);
      // 跳过已经完全落墨（1）或尚未开始（0）且状态未变化的笔画，每帧仅写入活跃窗口内的 3~6 条路径
      if (Math.abs(p - prev) < 0.004) {
        continue;
      }
      lastStrokeOpacities[i] = p;
      pathEls[i]!.style.opacity = p >= 0.996 ? "1" : p <= 0.004 ? "0" : p.toFixed(3);
    }
  };

  // 先同步一次初始笔画进度（接管冷启动时保证零跳帧）
  applyStrokeProgress(elapsedSec);

  const prewarmSmokeTexture = () => {
    if (smokeTexturePrewarmed || smokeCaptured || stopped || reducedMotion) return;
    const renderer = ensureSmokeRenderer();
    if (!renderer) return;
    smokeTexturePrewarmed = true;
    const sr = svgEl!.getBoundingClientRect?.();
    if (sr && sr.width > 2 && sr.height > 2) {
      cachedSvgRect = { left: sr.left, top: sr.top, width: sr.width, height: sr.height };
    }
    if (renderer.capture(svgEl!, sigGeometry.frames)) {
      smokeActive = true;
    }
  };

  const initSmokePhase = () => {
    if (smokeCaptured) return;
    smokeCaptured = true;
    overlayEl.dataset.pmxSigPhase = "smoke";

    // 若书写期尚未缓存到有效 SVG 矩形，则补充测量一次供汇聚起点使用
    if (!cachedSvgRect) {
      const sr = svgEl!.getBoundingClientRect?.();
      if (sr && sr.width > 2 && sr.height > 2) {
        cachedSvgRect = { left: sr.left, top: sr.top, width: sr.width, height: sr.height };
      } else {
        const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
        const vh = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
        const w = Math.min(vw * 0.66, 560);
        const h = (w * sigGeometry.h) / sigGeometry.w;
        cachedSvgRect = { left: (vw - w) * 0.5, top: (vh - h) * 0.5, width: w, height: h };
      }
    }

    // 确保全部笔画完全落墨并释放冷启动 CSS 动画
    for (let i = 0; i < pathEls.length; i++) {
      const pathEl = pathEls[i]!;
      if (pathEl.style.animation) {
        pathEl.style.animation = "";
      }
      if (lastStrokeOpacities[i] !== 1) {
        lastStrokeOpacities[i] = 1;
        pathEl.style.opacity = "1";
      }
    }

    const renderer = ensureSmokeRenderer();
    if (renderer) {
      // 仅在真实测量命中（found === true）时缓存左上角目标，未命中则留待汇聚阶段重测
      const target =
        cachedBrandTarget?.found === true ? cachedBrandTarget : measureTopLeftBrandTarget(doc);
      if (target.found) {
        cachedBrandTarget = target;
      }
      const stageRect = overlayEl.getBoundingClientRect?.();
      const sw = stageRect && stageRect.width > 1 ? stageRect.width : window.innerWidth || 1280;
      const sh = stageRect && stageRect.height > 1 ? stageRect.height : window.innerHeight || 800;
      const targetU = clamp01(target.rect.centerX / sw);
      const targetV = clamp01(1 - target.rect.centerY / sh);
      renderer.setTargetUv(targetU, targetV);

      if (!smokeActive && renderer.capture(svgEl!, sigGeometry.frames)) {
        smokeActive = true;
      }
      if (smokeActive) {
        renderer.render(0, 0);
        smokeCanvas!.style.display = "block";
      }
    }
  };

  const initConvergePhase = () => {
    if (convergeInitialized) return;
    convergeInitialized = true;
    overlayEl.dataset.pmxSigPhase = "converging";

    const target =
      cachedBrandTarget?.found === true ? cachedBrandTarget : measureTopLeftBrandTarget(doc);
    if (target.found) {
      cachedBrandTarget = target;
    }
    const vw = typeof window !== "undefined" ? window.innerWidth || 1280 : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
    const baseBox = cachedSvgRect ?? {
      left: vw * 0.22,
      top: vh * 0.38,
      width: Math.min(vw * 0.56, 520),
      height: 180,
    };

    convergeLayer!.innerHTML = "";
    convergingGlyphs = target.glyphRects.map((glyph, idx) => {
      const span = doc.createElement("span");
      span.className = "pmx-sig-glyph";
      span.dataset.pmxSigGlyph = glyph.letter;
      span.textContent = glyph.letter;
      span.style.fontFamily = target.typography.fontFamily;
      span.style.fontSize = target.typography.fontSize;
      span.style.fontWeight = target.typography.fontWeight;
      span.style.lineHeight = `${Math.max(12, glyph.height).toFixed(1)}px`;
      span.style.color = target.typography.color;
      if (target.typography.textShadow && target.typography.textShadow !== "none") {
        span.style.textShadow = target.typography.textShadow;
      }
      span.style.opacity = "0";
      convergeLayer!.appendChild(span);

      const anchorUv = SIGNATURE_LETTER_ANCHORS_UV[idx] ?? [0.5, 0.52];
      // 从烟雾略微抬升扩散后的中心区域起飞
      const startX = baseBox.left + baseBox.width * anchorUv[0];
      const startY = baseBox.top + baseBox.height * anchorUv[1] - 26;
      const targetX = glyph.left;
      const targetY = glyph.top;

      // 优美的上扬流光贝塞尔控制点，7 个字母略带弧度错落
      const midX = startX + (targetX - startX) * 0.42 - idx * 8;
      const arcLift = Math.min(110, Math.max(36, Math.abs(startY - targetY) * 0.32)) + idx * 6;
      const ctrlY = Math.min(startY, targetY) + Math.abs(startY - targetY) * 0.18 - arcLift * 0.35;

      return {
        el: span,
        startX,
        startY,
        ctrlX: midX,
        ctrlY,
        targetX,
        targetY,
        delayFrac: idx * 0.044,
        startScale: 2.35 + (idx === 0 ? 0.25 : 0),
        startRotDeg: (idx - 3) * 4.2,
        targetFound: target.found,
      };
    });

    // 优先使用 Web Animations API（合成器线程驱动 transform + opacity），在 jsdom/降级环境自动回退
    usingWaapiConverge = false;
    if (
      convergingGlyphs.length > 0 &&
      convergingGlyphs.every((g) => typeof g.el.animate === "function")
    ) {
      const spanDur = Math.max(0.25, 1 - 6 * 0.044);
      const glyphDurationMs = Math.max(120, Math.round((spanDur * convergeDur * 1000) / speed));
      const started: Animation[] = [];
      try {
        for (const g of convergingGlyphs) {
          const delayMs = Math.max(0, Math.round((g.delayFrac * convergeDur * 1000) / speed));
          const anim = g.el.animate(buildConvergeGlyphKeyframes(g), {
            delay: delayMs,
            duration: glyphDurationMs,
            easing: "linear",
            fill: "both",
          });
          started.push(anim);
        }
        convergeAnimations = started;
        usingWaapiConverge = true;
      } catch {
        for (const anim of started) {
          try {
            anim.cancel();
          } catch {}
        }
        convergeAnimations = [];
        usingWaapiConverge = false;
      }
    }
  };

  const updateConvergeFrame = (rawProgress: number) => {
    const pGlobal = clamp01(rawProgress);

    // 进度过半时同步点亮左上角 Prismux 图标徽章（在字母落定前夕衔接）
    if (!iconRevealed && pGlobal >= 0.48) {
      iconRevealed = true;
      setBootBrandPendingState(true, true, doc);
    }

    if (usingWaapiConverge) return;

    const spanDur = Math.max(0.25, 1 - 6 * 0.044);
    for (const g of convergingGlyphs) {
      const localP = clamp01((pGlobal - g.delayFrac) / spanDur);
      const frame = evaluateConvergeGlyphFrame(g, localP);
      g.el.style.opacity = frame.opacity;
      g.el.style.transform = frame.transform;
    }
  };

  const step = (ts: number) => {
    if (stopped) return;
    frameTickCount += 1;
    const rawFrameDtMs =
      prevRawTs === null ? Number.POSITIVE_INFINITY : Math.max(0, ts - prevRawTs);
    prevRawTs = ts;
    if (lastTickMs === null) {
      lastTickMs = ts;
    }
    const dt = Math.min(0.05, Math.max(0, (ts - lastTickMs) / 1000)) * speed;
    lastTickMs = ts;
    elapsedSec += dt;

    // 1. 落笔阶段（在落墨中段主线程完全空闲时轻量预烘烤 2D 柔雾金字塔，避开起笔首帧且切入烟雾 0ms 零卡顿）
    if (elapsedSec <= liftAt) {
      applyStrokeProgress(elapsedSec);
      if (!smokeTexturePrewarmed && (elapsedSec >= writeDur * 0.45 || frameTickCount >= 18)) {
        prewarmSmokeTexture();
      }
    }

    // 1.4 若冷启动主线程打包解析导致 CSS 落墨动画起跑偏晚，短暂等待最后一笔落定（上限 360ms 防滞留）
    if (elapsedSec >= liftAt && !settleGateCleared && isColdCssInkStillRunning()) {
      if (coldInkWaitStartedAtMs === null) {
        coldInkWaitStartedAtMs = ts;
      }
      if (ts - coldInkWaitStartedAtMs < 360) {
        if (!smokeTexturePrewarmed) {
          prewarmSmokeTexture();
        }
        elapsedSec = liftAt - 0.02;
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(step);
        } else {
          finishAll();
        }
        return;
      }
    }

    // 1.5 主线程稳定闸门：进入烟雾前等待冷启动挂载平稳 + 连续 2 帧洁净 rAF（< 25ms，上限 650ms）
    if (elapsedSec >= liftAt && !settleGateCleared) {
      if (!smokeTexturePrewarmed) {
        prewarmSmokeTexture();
      }
      if (settleStartedAtMs === null) {
        settleStartedAtMs = ts;
        cleanFrameStreak = 0;
        elapsedSec = liftAt;
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(step);
        } else {
          finishAll();
        }
        return;
      }
      if (rawFrameDtMs < PRISMUX_SIGNATURE_SETTLE_CLEAN_FRAME_MS) {
        cleanFrameStreak += 1;
      } else {
        cleanFrameStreak = 0;
      }
      if (
        cleanFrameStreak >= PRISMUX_SIGNATURE_SETTLE_REQUIRED_FRAMES ||
        ts - settleStartedAtMs >= PRISMUX_SIGNATURE_SETTLE_MAX_WAIT_MS
      ) {
        settleGateCleared = true;
        elapsedSec = liftAt;
      } else {
        elapsedSec = liftAt;
        if (typeof requestAnimationFrame === "function") {
          rafId = requestAnimationFrame(step);
        } else {
          finishAll();
        }
        return;
      }
    }

    // 2. 烟雾模糊与牵引阶段（烟雾完全消散后立即停绘释放 GPU）
    if (elapsedSec >= liftAt) {
      if (!smokeCaptured) {
        initSmokePhase();
      }
      const smokeElapsed = elapsedSec - liftAt;
      const smokeT = clamp01(smokeElapsed / smokeDur);
      const gatherT = clamp01((smokeT - 0.24) / 0.76);

      if (smokeActive && smokeRenderer) {
        if (!svgHidden) {
          const svgFade = clamp01(smokeElapsed / 0.16);
          if (svgFade >= 0.996) {
            svgEl!.style.opacity = "0";
            svgHidden = true;
          } else {
            svgEl!.style.opacity = (1 - easeOutCubic(svgFade)).toFixed(3);
          }
        }
        if (smokeT < 0.96) {
          smokeRenderer.render(smokeT, gatherT);
        } else if (smokeCanvas && smokeCanvas.style.display !== "none") {
          smokeCanvas.style.display = "none";
        }
      } else {
        // 无 Canvas2D 时的优雅 CSS 柔焦降级
        const cssP = easeOutCubic(smokeT);
        svgEl!.style.opacity = Math.max(0, 1 - cssP * 1.15).toFixed(3);
        svgEl!.style.transform = `translate3d(${(-48 * gatherT).toFixed(1)}px, ${(-38 * cssP).toFixed(1)}px, 0) scale(${(1 - 0.14 * gatherT).toFixed(4)})`;
      }

      if (skipHintEl && !skipHintHidden) {
        const hintFade = clamp01(smokeElapsed / 0.24);
        if (hintFade >= 0.996) {
          skipHintEl.style.opacity = "0";
          skipHintHidden = true;
        } else {
          skipHintEl.style.opacity = (0.52 * (1 - hintFade)).toFixed(3);
        }
      }
    }

    // 2.5 错峰解冻 #root：在背景淡出前独立一帧触发，避开 initSmokePhase 与 initConvergePhase
    if (!revealedWorkbench && elapsedSec >= backdropFadeStart - 0.06) {
      revealedWorkbench = true;
      options.onBeforeRevealWorkbench?.();
      overlayEl.style.backgroundColor = "transparent";
      overlayEl.style.backgroundImage = "none";
    }

    // 3. 遮罩背景 & 右下角立方体同步平滑淡出，露出主界面（此时左上角 logo 仍隐藏待聚）
    if (elapsedSec >= backdropFadeStart) {
      const fadeP = easeInOutCubic((elapsedSec - backdropFadeStart) / backdropFadeDur);
      const invAlpha = Math.max(0, 1 - fadeP);
      backdropEl!.style.opacity = invAlpha <= 0.002 ? "0" : invAlpha.toFixed(4);
      if (cubeCornerEl) {
        cubeCornerEl.style.opacity = invAlpha <= 0.002 ? "0" : invAlpha.toFixed(4);
        cubeCornerEl.style.transform = `translate3d(0, ${(8 * fadeP).toFixed(1)}px, 0) scale(${(1 - 0.08 * fadeP).toFixed(4)})`;
      }
    }

    // 4. 雾气汇聚成左上角真实 Prismux logo 文案
    if (elapsedSec >= convergeStart) {
      if (!convergeInitialized) {
        initConvergePhase();
      }
      const convergeP = clamp01((elapsedSec - convergeStart) / convergeDur);
      updateConvergeFrame(convergeP);
    }

    // 5. 精准落位 → 0ms 瞬间交接给真实侧边栏 DOM（动画完毕即刻秒开，无残留停顿）
    if (elapsedSec >= handoffAt) {
      if (!brandHandedOff) {
        brandHandedOff = true;
        updateConvergeFrame(1);
        overlayEl.dataset.pmxSigPhase = "handoff";
        setBootBrandPendingState(false, false, doc);
        convergeLayer!.style.transition = "none";
        convergeLayer!.style.opacity = "0";
        if (smokeCanvas) {
          smokeCanvas.style.transition = "none";
          smokeCanvas.style.opacity = "0";
          smokeCanvas.style.display = "none";
        }
        finishAll();
      }
      return;
    }

    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(step);
    } else {
      finishAll();
    }
  };

  if (typeof requestAnimationFrame === "function") {
    rafId = requestAnimationFrame(step);
  } else {
    finishAll();
  }

  return {
    stop,
    fastSkip(fadeMs = 180) {
      if (stopped) return;
      cleanupTimers();
      setBootBrandPendingState(false, false, doc);
      options.onBeforeRevealWorkbench?.();
      overlayEl.classList.add("pmx-boot-splash-skipping");
      overlayEl.classList.add("pmx-boot-splash-leaving");
      if (fadeMs <= 0) {
        finishAll();
        return;
      }
      skipTimer = setTimeout(() => {
        skipTimer = null;
        finishAll();
      }, fadeMs);
    },
  };
}
