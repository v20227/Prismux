/*
 * From Uiverse.io by dexter-st - https://uiverse.io/dexter-st/wicked-elephant-4
 * MIT License, Copyright (c) dexter-st
 * From Uiverse.io by AqFox - https://uiverse.io/AqFox/young-dragon-29
 * MIT License, Copyright (c) AqFox (Aquilix)
 */
/* oxlint-disable shadcn/no-unknown-classes -- scoped boot splash styles live in ./prismux-boot-splash.css */

import { msg, useGT, useLocale } from "gt-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { getActiveLocale, m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import {
  mountMinimalSignatureSplash,
  PRISMUX_SIGNATURE_TOTAL_DURATION_MS,
  setBootBrandPendingState,
  type SignatureSplashController,
} from "./prismuxSignatureIntro";
import "./prismux-boot-splash.css";

export const PRISMUX_BOOT_SPLASH_ID = "pmx-boot-splash";
export const PRISMUX_BOOT_SPLASH_COMPLETE_EVENT = "prismux:boot-splash-complete";
export const PRISMUX_BOOT_SPLASH_TEXT = "Prismux";
export const PRISMUX_BOOT_SPLASH_SUBTITLE = "Multi-Agent Workbench · One Prism, Eight Agents";
export const PRISMUX_BOOT_SPLASH_LETTERS = ["P", "r", "i", "s", "m", "u", "x"] as const;
export const PRISMUX_BOOT_LETTER_DELAYS_SEC = [
  0.1, 0.205, 0.31, 0.415, 0.521, 0.626, 0.731,
] as const;
export const PRISMUX_BOOT_CUBE_FACE_INDICES = [1, 2, 3, 4, 5, 6] as const;
export const PRISMUX_BOOT_SPLASH_MIN_DURATION_MS = 5000;
export const PRISMUX_BOOT_SPLASH_FADE_MS = 600;
export const PRISMUX_BOOT_SPLASH_MINIMAL_FADE_MS = 220;
export const PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS = 180;
export const PRISMUX_BOOT_SPLASH_DEFAULT_PREVIEW_MS = 5000;
export const PRISMUX_BOOT_SPLASH_WARMUP_MAX_MS = 350;
export const PRISMUX_BOOT_SPLASH_MAX_DPR = 1.5;
export const PRISMUX_BOOT_SPLASH_MAX_GL_DPR = 1.35;
export const PRISMUX_BOOT_SPLASH_MAX_DT_MS = 32;
export const PRISMUX_BOOT_PRISM_X = 0.195;
export const PRISMUX_BOOT_PRISM_Y = 0.56;
const PRISMUX_APPEARANCE_STORAGE_KEY = "prismux.appearance.v1";

export type PrismuxBootSplashMode = "cinematic" | "minimal";

export const PRISMUX_BOOT_SKIP_HINTS: Readonly<Record<string, string>> = {
  en: "Click or press Esc to skip",
  zh: "点击或按 Esc 跳过",
  "zh-TW": "點擊或按 Esc 跳過",
  ja: "クリックまたは Esc でスキップ",
  ko: "클릭하거나 Esc를 눌러 건너뛰기",
  de: "Klicken oder Esc drücken zum Überspringen",
  fr: "Cliquez ou appuyez sur Échap pour passer",
  es: "Haz clic o pulsa Esc para omitir",
  "pt-BR": "Clique ou pressione Esc para pular",
  ru: "Нажмите или нажмите Esc, чтобы пропустить",
};

export function resolveBootSplashSkipHint(locale?: string): string {
  const raw = (locale ?? getActiveLocale() ?? "en").trim();
  if (raw in PRISMUX_BOOT_SKIP_HINTS) {
    return PRISMUX_BOOT_SKIP_HINTS[raw]!;
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("zh-tw") || lower.startsWith("zh-hk") || lower.startsWith("zh-hant")) {
    return PRISMUX_BOOT_SKIP_HINTS["zh-TW"]!;
  }
  if (lower.startsWith("zh")) return PRISMUX_BOOT_SKIP_HINTS.zh!;
  if (lower.startsWith("ja")) return PRISMUX_BOOT_SKIP_HINTS.ja!;
  if (lower.startsWith("ko")) return PRISMUX_BOOT_SKIP_HINTS.ko!;
  if (lower.startsWith("de")) return PRISMUX_BOOT_SKIP_HINTS.de!;
  if (lower.startsWith("fr")) return PRISMUX_BOOT_SKIP_HINTS.fr!;
  if (lower.startsWith("es")) return PRISMUX_BOOT_SKIP_HINTS.es!;
  if (lower.startsWith("pt")) return PRISMUX_BOOT_SKIP_HINTS["pt-BR"]!;
  if (lower.startsWith("ru")) return PRISMUX_BOOT_SKIP_HINTS.ru!;
  return PRISMUX_BOOT_SKIP_HINTS.en!;
}

export interface BootAgentDescriptor {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly lightColor: string;
  readonly rgbVec: readonly [number, number, number];
  readonly lightVec: readonly [number, number, number];
  readonly glowRgba: string;
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly z: number;
  readonly depth: number;
  readonly revealDelay: number;
  readonly beamDelay: number;
  readonly floatDur: number;
  readonly floatPhase: number;
  readonly width: number;
  readonly height: number;
}

export const PRISMUX_BOOT_AGENTS: ReadonlyArray<BootAgentDescriptor> = [
  {
    id: "glm",
    name: "GLM",
    color: "#FF386B",
    lightColor: "#E11D48",
    rgbVec: [1.0, 0.22, 0.42],
    lightVec: [0.88, 0.08, 0.28],
    glowRgba: "255, 56, 107",
    x: 43.5,
    y: 16.2,
    scale: 0.88,
    z: 2,
    depth: 0.42,
    revealDelay: 1.12,
    beamDelay: 0.9,
    floatDur: 5.4,
    floatPhase: 0.1,
    width: 433,
    height: 620,
  },
  {
    id: "claude",
    name: "Claude",
    color: "#FF7828",
    lightColor: "#EA580C",
    rgbVec: [1.0, 0.47, 0.16],
    lightVec: [0.92, 0.32, 0.02],
    glowRgba: "255, 120, 40",
    x: 65.5,
    y: 16.3,
    scale: 0.88,
    z: 3,
    depth: 0.5,
    revealDelay: 1.22,
    beamDelay: 0.97,
    floatDur: 6.1,
    floatPhase: 1.4,
    width: 411,
    height: 620,
  },
  {
    id: "grok",
    name: "Grok",
    color: "#FFD038",
    lightColor: "#D97706",
    rgbVec: [1.0, 0.82, 0.22],
    lightVec: [0.86, 0.48, 0.0],
    glowRgba: "255, 208, 56",
    x: 89.5,
    y: 17.4,
    scale: 0.9,
    z: 2,
    depth: 0.46,
    revealDelay: 1.32,
    beamDelay: 1.04,
    floatDur: 5.8,
    floatPhase: 2.3,
    width: 491,
    height: 620,
  },
  {
    id: "gpt",
    name: "GPT",
    color: "#2CEAA3",
    lightColor: "#059669",
    rgbVec: [0.17, 0.92, 0.64],
    lightVec: [0.02, 0.62, 0.42],
    glowRgba: "44, 234, 163",
    x: 51.0,
    y: 49.7,
    scale: 0.92,
    z: 5,
    depth: 0.78,
    revealDelay: 1.06,
    beamDelay: 1.11,
    floatDur: 5.2,
    floatPhase: 0.8,
    width: 462,
    height: 620,
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    color: "#14D8FF",
    lightColor: "#0284C7",
    rgbVec: [0.08, 0.85, 1.0],
    lightVec: [0.0, 0.54, 0.86],
    glowRgba: "20, 216, 255",
    x: 71.5,
    y: 50.3,
    scale: 0.92,
    z: 5,
    depth: 0.84,
    revealDelay: 1.26,
    beamDelay: 1.18,
    floatDur: 5.6,
    floatPhase: 1.9,
    width: 520,
    height: 620,
  },
  {
    id: "qwen",
    name: "Qwen",
    color: "#5276FF",
    lightColor: "#2563EB",
    rgbVec: [0.32, 0.46, 1.0],
    lightVec: [0.15, 0.36, 0.94],
    glowRgba: "82, 118, 255",
    x: 90.0,
    y: 55.0,
    scale: 0.91,
    z: 3,
    depth: 0.58,
    revealDelay: 1.44,
    beamDelay: 1.25,
    floatDur: 6.4,
    floatPhase: 3.1,
    width: 473,
    height: 620,
  },
  {
    id: "gemini",
    name: "Gemini",
    color: "#A855F7",
    lightColor: "#7C3AED",
    rgbVec: [0.66, 0.33, 0.97],
    lightVec: [0.5, 0.18, 0.92],
    glowRgba: "168, 85, 247",
    x: 68.5,
    y: 83.6,
    scale: 0.89,
    z: 4,
    depth: 0.72,
    revealDelay: 1.38,
    beamDelay: 1.32,
    floatDur: 5.0,
    floatPhase: 2.7,
    width: 436,
    height: 620,
  },
  {
    id: "kimi",
    name: "Kimi",
    color: "#F464D8",
    lightColor: "#C026D3",
    rgbVec: [0.96, 0.39, 0.85],
    lightVec: [0.78, 0.12, 0.78],
    glowRgba: "244, 100, 216",
    x: 45.0,
    y: 83.5,
    scale: 0.89,
    z: 4,
    depth: 0.68,
    revealDelay: 1.18,
    beamDelay: 1.39,
    floatDur: 5.9,
    floatPhase: 0.5,
    width: 453,
    height: 620,
  },
];

declare global {
  interface Window {
    __pmxBootSplashStartedAt?: number;
    __pmxBootSplashDispose?: (() => void) | undefined;
    __pmxBootSplashMode?: PrismuxBootSplashMode;
    __pmxCinematicBootSplash?: boolean;
    __pmxSkipBootSplash?: boolean;
    __pmxSigBootStartedAt?: number;
    __pmxSigBootStopColdWriter?: (() => void) | undefined;
    __prismuxShowBootSplash?: (durationMs?: number, mode?: PrismuxBootSplashMode) => () => void;
  }
}

export function resolvePrismuxLogoSrc(): string {
  if (typeof window !== "undefined" && window.location?.protocol === "file:") {
    return "./prismux-logo.png";
  }
  return "/prismux-logo.png";
}

export function resolveBootAgentSrc(agentId: string): string {
  if (typeof window !== "undefined" && window.location?.protocol === "file:") {
    return `./boot-agents/${agentId}.webp`;
  }
  return `/boot-agents/${agentId}.webp`;
}

function letterDelaySeconds(index: number): string {
  const preset = PRISMUX_BOOT_LETTER_DELAYS_SEC[index];
  if (preset !== undefined) {
    return `${preset}s`;
  }
  return `${Number((0.1 + index * 0.105).toFixed(3))}s`;
}

function buildUniqueLetterEntries(text: string): ReadonlyArray<{
  readonly key: string;
  readonly letter: string;
  readonly delay: string;
}> {
  const counts = new Map<string, number>();
  return Array.from(text).map((letter, idx) => {
    const seen = (counts.get(letter) ?? 0) + 1;
    counts.set(letter, seen);
    return {
      key: `${letter}-${seen}`,
      letter,
      delay: letterDelaySeconds(idx),
    };
  });
}

function computeAgentEnterOffset(agent: BootAgentDescriptor): {
  readonly enterX: string;
  readonly enterY: string;
} {
  const dx = agent.x - PRISMUX_BOOT_PRISM_X * 100;
  const dy = agent.y - PRISMUX_BOOT_PRISM_Y * 100;
  const len = Math.hypot(dx, dy) || 1;
  return {
    enterX: `${((-dx / len) * 68).toFixed(1)}px`,
    enterY: `${((-dy / len) * 68).toFixed(1)}px`,
  };
}

function setBootSplashActiveFlag(active: boolean): void {
  if (typeof document === "undefined" || !document.documentElement?.dataset) {
    return;
  }
  if (active) {
    document.documentElement.dataset.pmxBootSplashActive = "1";
  } else {
    delete document.documentElement.dataset.pmxBootSplashActive;
  }
}

function PrismuxFallbackLogoSvg({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
    >
      <polygon points="32,7 57,51 7,51" className="pmx-boot-cube-fallback-outer" />
      <polygon points="32,20 45,45 19,45" className="pmx-boot-cube-fallback-inner" />
    </svg>
  );
}

const FALLBACK_SVG_MARKUP =
  '<svg class="pmx-boot-cube-fallback" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" hidden>' +
  '<polygon points="32,7 57,51 7,51" class="pmx-boot-cube-fallback-outer" />' +
  '<polygon points="32,20 45,45 19,45" class="pmx-boot-cube-fallback-inner" />' +
  "</svg>";

export const PRISMUX_BOOT_VS_SRC = `#version 300 es
  precision highp float;
  const vec2 POS[4] = vec2[](
    vec2(-1.0, -1.0),
    vec2( 1.0, -1.0),
    vec2(-1.0,  1.0),
    vec2( 1.0,  1.0)
  );
  out vec2 vUv;
  void main() {
    vec2 p = POS[gl_VertexID];
    vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    gl_Position = vec4(p, 0.0, 1.0);
  }
`;

export const PRISMUX_BOOT_FS_SRC = `#version 300 es
  precision highp float;

  in vec2 vUv;
  out vec4 fragColor;

  uniform vec2 u_res;
  uniform float u_time;
  uniform float u_elapsed;
  uniform vec2 u_mouse;
  uniform float u_light;
  uniform float u_reduced;
  uniform vec4 u_beams[8];
  uniform vec3 u_colors[8];
  uniform vec3 u_lcolors[8];

  const float PI = 3.14159265;

  float clamp01(float v) { return clamp(v, 0.0, 1.0); }
  float easeOutCubic(float t) { float u = clamp01(t); return 1.0 - pow(1.0 - u, 3.0); }
  float easeOutExpo(float t) { float u = clamp01(t); return u >= 1.0 ? 1.0 : 1.0 - pow(2.0, -10.0 * u); }

  mat2 rot2(float a) {
    float c = cos(a), s = sin(a);
    return mat2(c, -s, s, c);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float sum = 0.0;
    float amp = 0.5333;
    mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 3; i++) {
      sum += amp * vnoise(p);
      p = m * p * 2.03 + vec2(17.1, 31.7);
      amp *= 0.5;
    }
    return sum;
  }

  vec3 thinFilmSpectrum(float t) {
    vec3 a = vec3(0.56, 0.58, 0.64);
    vec3 b = vec3(0.42, 0.40, 0.36);
    vec3 c = vec3(1.00, 1.00, 1.00);
    vec3 d = vec3(0.02, 0.14, 0.34);
    return clamp(a + b * cos(6.28318 * (c * t + d)), 0.0, 1.0);
  }

  float sdSegment(vec2 p, vec2 a, vec2 b, out float proj) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(1e-6, dot(ba, ba)), 0.0, 1.0);
    proj = h;
    return length(pa - ba * h);
  }

  vec3 acesFilmic(vec3 x) {
    const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
    return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
  }

  float sdEqTri2D(vec2 p, float r) {
    const float k = 1.732050808;
    p.x = abs(p.x) - r;
    p.y = p.y + r / k;
    if (p.x + k * p.y > 0.0) p = vec2(p.x - k * p.y, -k * p.x - p.y) * 0.5;
    p.x -= clamp(p.x, -2.0 * r, 0.0);
    return -length(p) * sign(p.y);
  }

  vec3 applyPrismRot(vec3 p, mat2 rY, mat2 rX, mat2 rZ) {
    p.xz *= rY;
    p.yz *= rX;
    p.xy *= rZ;
    return p;
  }

  float mapPrism(vec3 p, mat3 prismMat, float enterScale) {
    vec3 tp = prismMat * p;
    float d2 = sdEqTri2D(tp.xy, 0.70) - 0.13;
    float halfZ = 0.28 + 0.062 * exp(-dot(tp.xy, tp.xy) * 2.1);
    vec2 w = vec2(d2, abs(tp.z) - halfZ);
    float d = min(max(w.x, w.y), 0.0) + length(max(w, 0.0)) - 0.088;
    return d * enterScale;
  }

  vec3 calcNormal(vec3 p, mat3 prismMat, float enterScale) {
    const vec2 k = vec2(1.0, -1.0);
    const float h = 0.0014;
    return normalize(
      k.xyy * mapPrism(p + k.xyy * h, prismMat, enterScale) +
      k.yyx * mapPrism(p + k.yyx * h, prismMat, enterScale) +
      k.yxy * mapPrism(p + k.yxy * h, prismMat, enterScale) +
      k.xxx * mapPrism(p + k.xxx * h, prismMat, enterScale)
    );
  }

  vec3 sampleStudioEnvironment(vec3 dir, vec2 uvNorm, float t, float introReveal, float lightMode) {
    vec3 darkBase = mix(vec3(0.004, 0.010, 0.032), vec3(0.018, 0.042, 0.115), exp(-dot(uvNorm, uvNorm) * 1.4));
    vec3 lightBase = mix(vec3(0.86, 0.91, 0.985), vec3(0.96, 0.978, 1.0), exp(-dot(uvNorm, uvNorm) * 1.0));

    vec2 p = vec2(dir.x * 1.85, dir.y * 2.15 + dir.z * 0.35);
    float slowT = t * 0.24;
    float w1 = sin(p.x * 2.1 - slowT * 1.7 + sin(p.y * 2.4 + slowT));
    float w2 = cos(p.x * 1.35 + p.y * 2.8 + slowT * 1.2 + 0.6 * sin(p.x * 3.1 - slowT));
    float ribbonAxis = exp(-pow(p.y - 0.14 * w1 - 0.06 * w2 - dir.x * 0.09, 2.0) * 14.0);
    float ribbonSecondary = exp(-pow(p.y + 0.11 + 0.16 * w2, 2.0) * 20.0);

    float phase = fract(0.58 + dir.x * 0.32 + 0.12 * w1 + 0.03 * t);
    vec3 iridA = thinFilmSpectrum(phase);
    vec3 iridB = thinFilmSpectrum(phase + 0.22);

    float softbox1 = exp(-pow(dir.y - 0.58, 2.0) * 26.0) * exp(-pow(dir.x - 0.20, 2.0) * 3.0);
    float softbox2 = exp(-pow(dir.y + 0.62, 2.0) * 30.0) * exp(-pow(dir.x + 0.26, 2.0) * 3.4);
    float horizonArc = exp(-pow(dir.y + 0.12 * sin(dir.x * 2.4), 2.0) * 42.0);

    vec3 darkSilk =
      iridA * ribbonAxis * 0.52 +
      iridB * ribbonSecondary * 0.34 +
      vec3(0.75, 0.90, 1.0) * (softbox1 * 0.92 + softbox2 * 0.38 + horizonArc * 0.28);

    vec3 lightSilk =
      mix(vec3(0.0), (iridA - 0.56) * 0.52, ribbonAxis) +
      mix(vec3(0.0), (iridB - 0.56) * 0.34, ribbonSecondary) +
      vec3(0.06, 0.16, 0.38) * (softbox1 * 0.28 + softbox2 * 0.18);

    if (lightMode < 0.5) return darkBase + darkSilk * introReveal;
    return lightBase + lightSilk * introReveal;
  }

  vec3 renderGalaxyFast(vec2 uv, float asp, float tLive, vec2 par) {
    vec2 gCenter = vec2(0.47, 0.52) + par * 0.12;
    vec2 gVec = uv - gCenter;
    gVec.x *= asp;
    vec2 gRot = rot2(-0.42) * gVec;
    float bend = 0.07 * sin(gRot.x * 1.9 + 0.6) + 0.03 * cos(gRot.x * 3.5);
    float distBand = gRot.y - bend;
    float galCloud = fbm(gRot * vec2(1.5, 2.9) + vec2(tLive * 0.012, -tLive * 0.008));
    float broadBand = exp(-distBand * distBand * 4.2);
    float coreBand = exp(-distBand * distBand * 16.0);
    vec2 vd = (uv - vec2(0.45, 0.48)) * vec2(1.0, 1.1);
    vec3 spaceVoid = mix(vec3(0.006, 0.010, 0.032), vec3(0.016, 0.030, 0.086), exp(-dot(vd, vd) * 1.4));
    vec3 darkGal = spaceVoid
      + vec3(0.08, 0.24, 0.60) * broadBand * (0.48 + 0.88 * galCloud)
      + vec3(0.30, 0.14, 0.56) * broadBand * smoothstep(0.32, 0.84, galCloud) * 0.68
      + mix(vec3(0.24, 0.50, 0.96), vec3(0.66, 0.44, 0.94), clamp01(gRot.x * 0.6 + 0.5)) * coreBand * 0.52;
    vec3 lightGal = mix(vec3(0.955, 0.972, 1.0), vec3(0.885, 0.928, 0.992), smoothstep(0.0, 0.95, uv.y));
    lightGal = mix(lightGal, vec3(0.85, 0.88, 0.99), broadBand * galCloud * 0.48);
    return mix(darkGal, lightGal, u_light);
  }

  vec3 renderCosmicGalaxy(vec2 uv, float asp, float tLive, vec2 par) {
    vec2 gCenter = vec2(0.47, 0.52) + par * 0.12;
    vec2 gVec = uv - gCenter;
    gVec.x *= asp;
    vec2 gRot = rot2(-0.42) * gVec;

    float bend = 0.07 * sin(gRot.x * 1.9 + 0.6) + 0.03 * cos(gRot.x * 3.5);
    float distBand = gRot.y - bend;

    vec2 warp = vec2(
      fbm(gRot * 1.85 + vec2(tLive * 0.012, -tLive * 0.008)),
      fbm(gRot * 1.85 + vec2(5.2 - tLive * 0.009, 1.3 + tLive * 0.011))
    );
    float galCloudA = fbm(gRot * vec2(1.4, 2.8) + warp * 0.95);
    float galCloudB = fbm(gRot * vec2(2.6, 4.4) - warp * 0.75 + vec2(9.1, 3.4));
    float dustLaneNoise = fbm(gRot * vec2(2.8, 7.2) + warp * 0.85);

    float broadBand = exp(-distBand * distBand * 4.2);
    float coreBand = exp(-distBand * distBand * 16.0);
    float dustRift = smoothstep(0.38, 0.78, dustLaneNoise) * exp(-distBand * distBand * 26.0);

    vec2 vd = (uv - vec2(0.45, 0.48)) * vec2(1.0, 1.1);
    vec3 spaceVoid = mix(
      vec3(0.006, 0.010, 0.032),
      vec3(0.016, 0.030, 0.086),
      exp(-dot(vd, vd) * 1.4)
    );
    vec3 galSapphire = vec3(0.08, 0.24, 0.60) * broadBand * (0.48 + 0.88 * galCloudA);
    vec3 galViolet = vec3(0.30, 0.14, 0.56) * broadBand * smoothstep(0.35, 0.85, galCloudB) * 0.74;
    vec3 galCoreGlow = mix(vec3(0.24, 0.50, 0.96), vec3(0.66, 0.44, 0.94), clamp01(gRot.x * 0.6 + 0.5))
                     * coreBand * smoothstep(0.28, 0.82, galCloudA) * 0.56;
    vec3 galRose = vec3(0.56, 0.18, 0.48) * coreBand * smoothstep(0.54, 0.90, galCloudB) * 0.36;

    vec3 darkGal = spaceVoid + (galSapphire + galViolet + galCoreGlow + galRose) * (1.0 - dustRift * 0.68);
    darkGal += vec3(0.025, 0.04, 0.12) * galCloudA * 0.45;

    vec3 lightGal = mix(
      vec3(0.955, 0.972, 1.0),
      vec3(0.885, 0.928, 0.992),
      smoothstep(0.0, 0.95, uv.y)
    );
    vec3 lightVeil = mix(vec3(0.82, 0.89, 1.0), vec3(0.90, 0.83, 0.98), clamp01(galCloudB));
    lightGal = mix(lightGal, lightVeil, broadBand * smoothstep(0.32, 0.85, galCloudA) * 0.54);

    vec3 col = mix(darkGal, lightGal, u_light);

    float brandQuiet = smoothstep(0.14, 0.34, length((uv - vec2(0.16, 0.10)) * vec2(1.0, 1.65)));

    {
      vec2 stGrid = (uv + par * 0.05) * vec2(118.0 * asp, 118.0);
      vec2 cell = floor(stGrid);
      vec2 jit = (vec2(hash21(cell + 1.3), hash21(cell + 7.9)) - 0.5) * 0.78;
      vec2 f = fract(stGrid) - 0.5 - jit;
      float rnd = hash21(cell + 13.7);
      float densityThresh = mix(0.962, 0.842, broadBand * (1.0 - dustRift * 0.6));
      if (rnd > densityThresh) {
        float tw = 0.55 + 0.45 * sin(tLive * (1.4 + rnd * 2.8) + rnd * 60.0);
        float dotS = exp(-dot(f, f) * 86.0) * tw * brandQuiet;
        vec3 starTint = mix(vec3(0.75, 0.88, 1.0), thinFilmSpectrum(fract(rnd * 19.3)), 0.35);
        col += mix(starTint * 0.68, vec3(0.28, 0.42, 0.82) * 0.14, u_light) * dotS;
      }
    }

    {
      vec2 stGrid2 = (uv + par * 0.11) * vec2(40.0 * asp, 40.0);
      vec2 cell2 = floor(stGrid2);
      vec2 jit2 = (vec2(hash21(cell2 + 31.1), hash21(cell2 + 47.3)) - 0.5) * 0.72;
      vec2 f2 = fract(stGrid2) - 0.5 - jit2;
      float rnd2 = hash21(cell2 + 91.7);
      if (rnd2 > 0.938) {
        float tw2 = 0.58 + 0.42 * sin(tLive * (1.9 + rnd2 * 2.5) + rnd2 * 45.0);
        float coreD = exp(-dot(f2, f2) * 78.0);
        float crossRay = 0.0;
        if (rnd2 > 0.980) {
          crossRay = exp(-abs(f2.x) * 42.0) * exp(-abs(f2.y) * 5.2)
                   + exp(-abs(f2.y) * 42.0) * exp(-abs(f2.x) * 5.2);
          crossRay *= 0.44;
        }
        vec3 sHue = mix(vec3(1.0), thinFilmSpectrum(fract(rnd2 * 27.1)), 0.45);
        col += mix(sHue * (coreD * 1.12 + crossRay), vec3(0.24, 0.38, 0.86) * (coreD * 0.25 + crossRay * 0.18), u_light) * tw2 * brandQuiet;
      }
    }

    return col;
  }

  void main() {
    float asp = u_res.x / max(1.0, u_res.y);
    float tLive = u_time;
    float el = u_elapsed;
    vec2 par = vec2(u_mouse.x * 0.014 * asp, u_mouse.y * 0.014);
    vec2 q = vec2(vUv.x * asp, vUv.y);

    vec3 bgCol = renderCosmicGalaxy(vUv, asp, tLive, par);

    float lev = (1.0 - u_reduced) * sin(tLive * 1.10) * 0.007;
    vec2 pCenter = vec2(${PRISMUX_BOOT_PRISM_X.toFixed(3)} * asp, ${PRISMUX_BOOT_PRISM_Y.toFixed(3)} + lev) + par * 0.45;
    float pRayScale = 0.258;
    vec2 rayUV = vec2((q.x - pCenter.x) / pRayScale, -(q.y - pCenter.y) / pRayScale);

    float awake = u_reduced > 0.5 ? 1.0 : clamp01(el / 0.88);
    float easeOutQuint = 1.0 - pow(1.0 - awake, 5.0);
    float enterScale = mix(0.72, 1.0, easeOutQuint);
    float prismAlpha = u_reduced > 0.5 ? 1.0 : smoothstep(0.02, 0.36, el);

    vec2 strikePt = pCenter + vec2(-0.088, 0.008);
    vec2 dispExit = pCenter + vec2(0.068, -0.004);

    vec3 opticalLight = vec3(0.0);
    float whiteCoreMask = 0.0;
    float whiteSheathMask = 0.0;

    {
      vec2 dp = q - pCenter;
      float distP = length(dp);
      if (distP < 0.36 && prismAlpha > 0.002) {
        float angle = atan(dp.y, dp.x);
        float ring1 = exp(-abs(distP - 0.195) * 600.0);
        float ring2 = exp(-abs(distP - 0.262) * 640.0);
        float arc1 = smoothstep(-0.32, 0.66, sin(angle + 0.55 - tLive * 0.18));
        float arc2 = smoothstep(-0.22, 0.72, cos(angle + 1.15 + tLive * 0.14));
        vec3 ringCol1 = mix(vec3(0.55, 0.84, 1.0) * 0.52, vec3(0.20, 0.40, 0.86) * 0.32, u_light);
        vec3 ringCol2 = mix(vec3(0.68, 0.58, 1.0) * 0.36, vec3(0.32, 0.36, 0.82) * 0.24, u_light);
        opticalLight += (ringCol1 * ring1 * arc1 + ringCol2 * ring2 * arc2) * prismAlpha;
      }
      float pHalo = exp(-dot(dp, dp) * 20.0) * prismAlpha;
      opticalLight += mix(vec3(0.20, 0.44, 0.94), vec3(0.16, 0.38, 0.84) * 0.18, u_light) * pHalo * 0.36;
    }

    float beamProg = u_reduced > 0.5 ? 1.0 : easeOutExpo(max(0.0, el - 0.14) / 0.68);
    if (beamProg > 0.01) {
      vec2 laserStart = vec2(-0.04 * asp, pCenter.y + 0.042) + par * 0.22;
      vec2 laserEnd = mix(laserStart, strikePt + vec2(0.018, -0.002), beamProg);
      float lp;
      float dLaser = sdSegment(q, laserStart, laserEnd, lp);
      if (dLaser < 0.18) {
        float beamDir = dot(q - laserStart, normalize(laserEnd - laserStart));
        if (beamDir >= -0.01) {
          float pulse = 0.92 + 0.08 * sin(lp * 20.0 - tLive * 7.5);
          float reveal = smoothstep(0.0, 0.08, beamProg);
          float core = exp(-dLaser * 680.0);
          float sheath = exp(-dLaser * 185.0) * pulse;
          float aura = exp(-dLaser * 46.0);
          whiteCoreMask = core * reveal;
          whiteSheathMask = sheath * reveal;
          opticalLight += (core * 3.6 * vec3(1.0) + sheath * 1.1 * vec3(0.86, 0.94, 1.0) + aura * 0.26 * vec3(0.74, 0.88, 1.0)) * reveal;
        }
      }
    }

    float fbmAura = el > 0.88 || u_reduced > 0.5 ? fbm(vec2(q.x * 3.0 - tLive * 0.40, q.y * 4.8 + tLive * 0.14)) : 0.5;
    for (int i = 0; i < 8; i++) {
      vec4 bm = u_beams[i];
      float tNorm = u_reduced > 0.5 ? 1.0 : (el - bm.z) / 0.68;
      if (tNorm <= 0.0) continue;
      float prog = easeOutCubic(tNorm);

      vec2 anchor = vec2(bm.x * asp, bm.y) + par * (0.45 + float(i) * 0.03);
      float specFrac = float(i) / 7.0;
      vec2 facetOrigin = dispExit + vec2(0.0, (specFrac - 0.5) * 0.072);
      vec2 dir = normalize(anchor - facetOrigin);
      float maxLen = (1.18 * asp - facetOrigin.x) / max(0.18, dir.x);

      // Hard cutoff prevents ribbons from projecting backwards to the left of the prism.
      float fwd = dot(q - facetOrigin, dir);
      if (fwd <= -0.004) continue;
      float distProj = clamp(fwd / max(1e-4, maxLen), 0.0, 1.0);
      if (distProj > prog + 0.08) continue;

      float silkOffset = (fbmAura - 0.5) * 0.042 * smoothstep(0.0, 0.45, distProj)
                       + sin(distProj * 8.0 - tLive * 1.7 + float(i) * 0.9) * 0.009 * smoothstep(0.0, 0.3, distProj);
      vec2 perp = vec2(-dir.y, dir.x);
      float perpDist = abs(dot(q - facetOrigin, perp) - silkOffset);
      float halfW = mix(0.004, 0.042, smoothstep(0.0, 0.52, distProj));
      float dAnchor = length(q - anchor);
      bool nearRibbon = perpDist < halfW * 4.2;
      bool nearHalo = dAnchor < 0.34;
      bool hasComet = u_reduced < 0.5 && tNorm < 1.25;
      if (!nearRibbon && !nearHalo && !hasComet) continue;

      float birthMask = smoothstep(-0.002, 0.042, fwd);
      float hoverBoost = 1.0 + bm.w * 0.55;
      vec3 rayCol = mix(u_colors[i], u_lcolors[i], u_light * 0.85);

      if (nearRibbon) {
        float tailFade = smoothstep(1.0, 0.42, distProj) * (0.74 + 0.26 * sin(distProj * 14.0 - tLive * 3.8 + float(i)));
        float waveMask = birthMask * (1.0 - smoothstep(max(0.0, prog - 0.03), prog + 0.015, distProj));
        float mist = exp(-pow(perpDist / halfW, 1.5)) * 0.40;
        float silk = exp(-pow(perpDist / (halfW * 0.38), 1.8)) * 0.74;
        float spine = exp(-perpDist * 400.0) * (1.15 + 0.38 * sin(distProj * 24.0 - tLive * 6.5));
        vec3 coreMix = mix(vec3(1.0), rayCol, smoothstep(0.0, 0.18, distProj));
        vec3 rib = (mist * rayCol + silk * mix(rayCol, vec3(1.0), 0.22) + spine * coreMix)
                 * tailFade * waveMask * hoverBoost * (1.0 + 0.28 * (fbmAura - 0.5));
        opticalLight += rib;
      }

      if (nearHalo) {
        float halo = exp(-dAnchor * dAnchor * 72.0) * 0.22 * smoothstep(0.25, 0.95, tNorm) * hoverBoost * birthMask;
        opticalLight += rayCol * halo;
      }

      if (hasComet) {
        vec2 headPt = facetOrigin + dir * (maxLen * prog);
        float dh = length(q - headPt);
        if (dh < 0.22) {
          float comet = exp(-dh * dh * 340.0) * sin(clamp01(tNorm / 1.25) * PI) * 1.35 * birthMask;
          opticalLight += mix(rayCol, vec3(1.0), 0.65) * comet;
        }
      }
    }

    float strikeAge = u_reduced > 0.5 ? 99.0 : (el - 0.78);
    if (strikeAge > 0.0) {
      float burst = strikeAge < 0.9 ? exp(-strikeAge * 3.6) : 0.0;
      float shimmer = 0.88 + 0.12 * sin(tLive * 3.0);

      if (u_reduced < 0.5 && strikeAge < 0.95) {
        float dCenter = length(q - pCenter);
        float p1 = easeOutCubic(strikeAge / 0.85);
        float r1 = 0.04 + p1 * 0.42;
        float ring1 = exp(-abs(dCenter - r1) * 195.0) * (1.0 - p1) * 1.15;
        opticalLight += vec3(0.70, 0.92, 1.0) * ring1;
        if (strikeAge > 0.08) {
          float p2 = easeOutCubic((strikeAge - 0.08) / 0.86);
          float r2 = 0.03 + p2 * 0.56;
          float ring2 = exp(-abs(dCenter - r2) * 175.0) * (1.0 - p2) * 0.72;
          opticalLight += vec3(0.68, 0.45, 1.0) * ring2;
        }
      }

      vec2 fDelta = q - strikePt;
      if (abs(fDelta.y) < 0.04) {
        float flareStreak = exp(-abs(fDelta.y) * 290.0) * exp(-abs(fDelta.x) * mix(5.5, 2.5, burst));
        vec3 flareHue = mix(vec3(0.86, 0.95, 1.0), vec3(0.75, 0.62, 1.0), smoothstep(0.0, 0.22, fDelta.x));
        flareHue = mix(flareHue, vec3(1.0), exp(-abs(fDelta.x) * 20.0));
        opticalLight += flareHue * flareStreak * (0.55 + burst * 1.65) * shimmer;
      }
    }

    vec3 baseDark = bgCol + opticalLight;
    float optEnergy = max(max(opticalLight.r, opticalLight.g), opticalLight.b);
    vec3 optChroma = optEnergy > 0.001 ? opticalLight / optEnergy : vec3(1.0);
    float inkMask = 1.0 - exp(-optEnergy * 1.15);
    vec3 baseLight = mix(bgCol, mix(optChroma * 0.78, vec3(1.0), smoothstep(1.3, 3.2, optEnergy) * 0.72), inkMask * 0.74);

    baseLight = mix(baseLight, vec3(0.36, 0.50, 0.74), clamp01(whiteSheathMask * 0.42));
    baseLight = mix(baseLight, vec3(1.0), clamp01(whiteCoreMask * 0.96));

    vec3 color = mix(baseDark, baseLight, u_light);

    vec3 ro = vec3(u_mouse.x * 0.14, u_mouse.y * 0.10, 3.05);
    vec3 rd = normalize(vec3(rayUV, -2.25));
    float bSph = dot(ro, rd);
    float cSph = dot(ro, ro) - 1.38 * 1.38;
    float pixelWorld = 2.0 / (max(1.0, u_res.y) * pRayScale);

    if (bSph * bSph - cSph > 0.0 && prismAlpha > 0.002) {
      float invScale = 1.0 / max(0.001, enterScale);
      mat2 rY = rot2(0.58 + sin(tLive * 0.34) * 0.14 + (1.0 - enterScale) * -0.85 + u_mouse.x * 0.34);
      mat2 rX = rot2(0.24 + sin(tLive * 0.55) * 0.04 + u_mouse.y * 0.22);
      mat2 rZ = rot2(-0.05 + 0.03 * sin(tLive * 0.42));
      mat3 prismMat = mat3(
        applyPrismRot(vec3(invScale, 0.0, 0.0), rY, rX, rZ),
        applyPrismRot(vec3(0.0, invScale, 0.0), rY, rX, rZ),
        applyPrismRot(vec3(0.0, 0.0, invScale), rY, rX, rZ)
      );

      float tDist = 0.65;
      float minDist = 10.0;
      float bestT = 0.65;
      bool hit1 = false;
      for (int i = 0; i < 44; i++) {
        vec3 p = ro + rd * tDist;
        float d = mapPrism(p, prismMat, enterScale);
        if (d < minDist) { minDist = d; bestT = tDist; }
        if (d < 0.0005) { hit1 = true; bestT = tDist; break; }
        tDist += d * 0.86;
        if (tDist > 5.0) break;
      }

      float edgeCov = hit1 ? 1.0 : smoothstep(pixelWorld * 1.65, 0.0, minDist);
      if (edgeCov > 0.002) {
        vec3 p1 = ro + rd * bestT;
        vec3 N1 = calcNormal(p1, prismMat, enterScale);
        vec3 V1 = -rd;
        float NdotV1 = max(dot(N1, V1), 0.001);

        float F1 = 0.045 + 0.955 * pow(1.0 - NdotV1, 4.4);
        float bevelRim1 = pow(1.0 - NdotV1, 2.6);
        vec3 R1 = reflect(rd, N1);
        vec3 reflEnv = sampleStudioEnvironment(R1, vUv - 0.5, tLive, 1.0, u_light);

        vec3 rdIn = refract(rd, N1, 1.0 / 1.52);
        if (dot(rdIn, rdIn) < 0.001) rdIn = rd;
        rdIn = normalize(rdIn);

        vec3 pIn = p1 - N1 * 0.014;
        float tIn = 0.0;
        for (int i = 0; i < 24; i++) {
          float dIn = -mapPrism(pIn + rdIn * tIn, prismMat, enterScale);
          if (dIn < 0.0012) break;
          tIn += max(dIn * 0.86, 0.003);
          if (tIn > 2.4) break;
        }
        for (int k = 0; k < 2; k++) {
          float dErr = -mapPrism(pIn + rdIn * tIn, prismMat, enterScale);
          tIn += dErr * 0.78;
        }
        float thick = clamp(tIn + 0.014, 0.05, 1.85);
        vec3 p2 = pIn + rdIn * tIn;
        vec3 N2in = -calcNormal(p2, prismMat, enterScale);
        if (dot(rdIn, N2in) > 0.0) N2in = -N2in;

        vec3 reflIn = reflect(rdIn, N2in);
        float cos2 = clamp(dot(-rdIn, N2in), 0.0, 1.0);
        float fBack = pow(1.0 - cos2, 3.2);
        vec3 rdSafeR = refract(rdIn, N2in, 1.32);
        vec3 rdSafeG = refract(rdIn, N2in, 1.38);
        vec3 rdSafeB = refract(rdIn, N2in, 1.44);
        vec3 rdOutR = dot(rdSafeR, rdSafeR) > 0.001 ? normalize(mix(normalize(rdSafeR), reflIn, fBack * 0.68)) : reflIn;
        vec3 rdOutG = dot(rdSafeG, rdSafeG) > 0.001 ? normalize(mix(normalize(rdSafeG), reflIn, fBack * 0.68)) : reflIn;
        vec3 rdOutB = dot(rdSafeB, rdSafeB) > 0.001 ? normalize(mix(normalize(rdSafeB), reflIn, fBack * 0.68)) : reflIn;

        vec2 uvRefr = clamp(vUv + mix(rdOutG.xy, -N1.xy, 0.35) * 0.055, 0.0, 1.0);
        vec3 galBehind = renderGalaxyFast(uvRefr, asp, tLive, par);
        vec3 studioR = sampleStudioEnvironment(rdOutR, rdOutR.xy * 0.25, tLive, 1.0, u_light);
        vec3 studioG = sampleStudioEnvironment(rdOutG, rdOutG.xy * 0.28, tLive, 1.0, u_light);
        vec3 studioB = sampleStudioEnvironment(rdOutB, rdOutB.xy * 0.31, tLive, 1.0, u_light);
        vec3 exitDispersion = vec3(studioR.r, studioG.g, studioB.b);

        float backRim = pow(1.0 - max(cos2, 0.001), 2.8);
        float tirFactor = smoothstep(0.45, 0.92, fBack);
        float fluidWave = sin(p1.x * 3.4 + p2.y * 2.6 - tLive * 0.55) * 0.5 + 0.5;
        float iridPhase = fract(NdotV1 * 1.15 + N2in.x * 0.42 + fluidWave * 0.28 + thick * 0.25 + tLive * 0.04);
        vec3 rimColor = thinFilmSpectrum(iridPhase);
        vec3 tirColor = thinFilmSpectrum(fract(iridPhase + 0.28));

        vec3 keyDir = normalize(vec3(-0.60 + 0.22 * cos(tLive * 0.45), 0.78, 0.76));
        vec3 fillDir = normalize(vec3(0.78, -0.26, 0.58));
        vec3 H1 = normalize(keyDir + V1);
        vec3 H2 = normalize(fillDir + V1);
        vec3 Hback = normalize(keyDir - rdIn);
        float specKey = pow(max(dot(N1, H1), 0.0), 115.0);
        float specFill = pow(max(dot(N1, H2), 0.0), 34.0);
        float specBack = pow(max(dot(N2in, Hback), 0.0), 46.0);

        vec3 tpMid = prismMat * (0.5 * (p1 + p2));
        float refrBend = exp(-abs(tpMid.y - (-0.05 * tpMid.x)) * mix(16.0, 4.8, clamp01(tpMid.x * 0.8 + 0.5)))
                       * smoothstep(-0.82, 0.82, tpMid.x) * clamp01((el - 0.16) * 3.5);
        vec3 internalRainbow = thinFilmSpectrum(fract(0.54 - tpMid.y * 0.65 + tpMid.x * 0.16));

        vec3 beerDark = exp(-thick * vec3(1.18, 0.58, 0.18));
        vec3 beerLight = exp(-thick * vec3(0.24, 0.12, 0.03));

        vec3 interiorDark = (galBehind * 0.82 + exitDispersion * 0.60) * beerDark;
        interiorDark += mix(vec3(0.28, 0.64, 1.0), tirColor, 0.70) * backRim * 0.74;
        interiorDark += tirColor * tirFactor * 0.26;
        interiorDark += vec3(0.86, 0.95, 1.0) * specBack * 0.56;
        interiorDark += mix(vec3(1.0), internalRainbow, clamp01(tpMid.x * 0.75 + 0.38)) * refrBend * 0.42;

        vec3 glassDark = mix(interiorDark, reflEnv, F1 * 0.82);
        glassDark += mix(vec3(0.32, 0.64, 1.0), rimColor, 0.74) * (0.03 + 0.96 * bevelRim1);
        glassDark += vec3(1.00, 0.99, 0.98) * specKey * 2.25;
        glassDark += rimColor * specFill * 0.62;

        vec3 quartzBody = mix(galBehind * vec3(0.88, 0.93, 1.0), exitDispersion, 0.42) * beerLight;
        quartzBody = mix(quartzBody, mix(vec3(0.20, 0.42, 0.90), tirColor * 0.86, 0.56), backRim * 0.58);
        quartzBody = mix(quartzBody, mix(quartzBody, tirColor * 0.88, 0.48), tirFactor * 0.30);
        quartzBody += mix(vec3(1.0), internalRainbow * 0.92, clamp01(tpMid.x * 0.75 + 0.38)) * refrBend * 0.30;

        vec3 glassLight = mix(quartzBody, mix(vec3(0.86, 0.92, 1.0), reflEnv, 0.62), F1 * 0.68);
        glassLight = mix(glassLight, mix(vec3(0.18, 0.38, 0.88), rimColor * 0.82, 0.64), bevelRim1 * 0.74);
        glassLight += vec3(1.0) * specKey * 1.75;
        glassLight += mix(vec3(0.24, 0.46, 0.92), rimColor, 0.65) * specFill * 0.32;

        vec3 glassFinal = mix(glassDark, glassLight, u_light);
        float glassAlpha = mix(0.88, 1.0, max(bevelRim1, F1)) * prismAlpha * edgeCov;
        color = mix(color, glassFinal, glassAlpha);
      }
    }

    float exitKiss = exp(-dot(q - dispExit, q - dispExit) * 320.0) * prismAlpha * clamp01((el - 0.82) * 3.2);
    color += mix(vec3(0.84, 0.95, 1.0) * 0.48, vec3(0.95, 0.98, 1.0) * 0.28, u_light) * exitKiss;

    vec2 vDist = (vUv - 0.5) * vec2(1.06, 1.12);
    if (u_light < 0.5) {
      color *= smoothstep(1.20, 0.18, length(vDist) * 0.84);
      color = acesFilmic(color * 1.12);
    } else {
      color *= mix(1.0, 0.955, smoothstep(0.28, 0.90, length(vDist)));
      color = clamp(color, 0.0, 1.0);
    }

    float dither = (hash21(gl_FragCoord.xy + fract(tLive) * 100.0) - 0.5) / 255.0;
    fragColor = vec4(clamp(color + dither, 0.0, 1.0), 1.0);
  }
`;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  return 1 - Math.pow(1 - u, 3);
}

function easeOutExpo(t: number): number {
  const u = clamp01(t);
  return u >= 1 ? 1 : 1 - Math.pow(2, -10 * u);
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  alpha: number,
): void {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.quadraticCurveTo(x, y, x, y + radius);
  ctx.quadraticCurveTo(x, y, x - radius, y);
  ctx.quadraticCurveTo(x, y, x, y - radius);
  ctx.fill();
}

function traceRoundedTriangle(
  ctx: CanvasRenderingContext2D,
  vertices: Float64Array,
  cornerRadius: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const prevIdx = ((i + 2) % 3) * 2;
    const currIdx = i * 2;
    const nextIdx = ((i + 1) % 3) * 2;
    const currX = vertices[currIdx]!;
    const currY = vertices[currIdx + 1]!;
    const v1x = vertices[prevIdx]! - currX;
    const v1y = vertices[prevIdx + 1]! - currY;
    const v2x = vertices[nextIdx]! - currX;
    const v2y = vertices[nextIdx + 1]! - currY;
    const l1 = Math.hypot(v1x, v1y) || 1;
    const l2 = Math.hypot(v2x, v2y) || 1;
    const r = Math.min(cornerRadius, l1 * 0.25, l2 * 0.25);
    const p1x = currX + (v1x / l1) * r;
    const p1y = currY + (v1y / l1) * r;
    const p2x = currX + (v2x / l2) * r;
    const p2y = currY + (v2y / l2) * r;
    if (i === 0) ctx.moveTo(p1x, p1y);
    else ctx.lineTo(p1x, p1y);
    ctx.quadraticCurveTo(currX, currY, p2x, p2y);
  }
  ctx.closePath();
}

interface FallbackStarBuffers {
  readonly count: number;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly r: Float32Array;
  readonly phase: Float32Array;
  readonly glint: Uint8Array;
  readonly triVerts: Float64Array;
}

function renderCanvas2DFallback(
  ctx: CanvasRenderingContext2D,
  stars: FallbackStarBuffers,
  vw: number,
  vh: number,
  dpr: number,
  elapsed: number,
  timeSec: number,
  parX: number,
  parY: number,
  isLight: boolean,
  reducedMotion: boolean,
  hoverWeights: Float32Array,
): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bgGrad = ctx.createLinearGradient(0, 0, vw, vh);
  if (isLight) {
    bgGrad.addColorStop(0, "#f4f7fe");
    bgGrad.addColorStop(0.55, "#eaf0fc");
    bgGrad.addColorStop(1, "#e2eafb");
  } else {
    bgGrad.addColorStop(0, "#030510");
    bgGrad.addColorStop(0.5, "#08122b");
    bgGrad.addColorStop(1, "#04081a");
  }
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, vw, vh);

  ctx.save();
  ctx.translate(vw * 0.48 + parX * 0.12, vh * 0.52 + parY * 0.12);
  ctx.rotate(-0.42);
  const bandGrad = ctx.createLinearGradient(0, -vh * 0.28, 0, vh * 0.28);
  bandGrad.addColorStop(0, "transparent");
  bandGrad.addColorStop(0.5, isLight ? "rgba(99, 134, 244, 0.14)" : "rgba(56, 118, 255, 0.22)");
  bandGrad.addColorStop(1, "transparent");
  ctx.fillStyle = bandGrad;
  ctx.fillRect(-vw, -vh * 0.3, vw * 2, vh * 0.6);
  ctx.restore();

  const dotFill = isLight ? "rgba(59, 130, 246, 0.25)" : "rgba(219, 234, 254, 0.78)";
  const glintFill = isLight ? "#60a5fa" : "#dbeafe";
  const glintScale = isLight ? 0.32 : 0.72;
  for (let i = 0; i < stars.count; i++) {
    const nx = stars.x[i]!;
    const ny = stars.y[i]!;
    if (nx < 0.36 && ny < 0.18) continue;
    const tw = reducedMotion ? 0.85 : 0.55 + 0.45 * Math.sin(timeSec * 2.1 + stars.phase[i]!);
    const sx = nx * vw + parX * 0.08;
    const sy = ny * vh + parY * 0.08;
    const sr = stars.r[i]!;
    if (stars.glint[i] === 1) {
      drawFourPointStar(ctx, sx, sy, sr * 3.4, glintFill, tw * glintScale);
    } else {
      ctx.fillStyle = dotFill;
      ctx.globalAlpha = tw;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  const lev = reducedMotion ? 0 : Math.sin(timeSec * 1.1) * 0.007 * vh;
  const pCenterX = PRISMUX_BOOT_PRISM_X * vw + parX * 0.45;
  const pCenterY = PRISMUX_BOOT_PRISM_Y * vh + lev + parY * 0.45;
  const asp = vw / Math.max(1, vh);
  const strikeX = pCenterX - (0.088 / asp) * vw;
  const strikeY = pCenterY + 0.008 * vh;
  const dispX = pCenterX + (0.068 / asp) * vw;
  const dispY = pCenterY - 0.004 * vh;

  ctx.save();
  ctx.globalCompositeOperation = isLight ? "source-over" : "screen";

  const inProg = reducedMotion ? 1 : easeOutExpo(Math.max(0, elapsed - 0.14) / 0.68);
  if (inProg > 0.01) {
    const startX = -0.04 * vw + parX * 0.22;
    const startY = pCenterY + 0.042 * vh + parY * 0.22;
    const endX = startX + (strikeX - startX) * inProg;
    const endY = startY + (strikeY - startY) * inProg;
    ctx.strokeStyle = isLight ? "rgba(96, 165, 250, 0.38)" : "rgba(186, 230, 253, 0.45)";
    ctx.lineWidth = 8;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.lineTo(endX, endY);
    ctx.stroke();
  }

  for (let i = 0; i < PRISMUX_BOOT_AGENTS.length; i++) {
    const ag = PRISMUX_BOOT_AGENTS[i]!;
    const tNorm = reducedMotion ? 1 : (elapsed - ag.beamDelay) / 0.68;
    if (tNorm <= 0) continue;
    const prog = easeOutCubic(tNorm);
    const facetY = dispY + (i / 7 - 0.5) * 0.072 * vh;
    const anchorX = (ag.x / 100) * vw + parX * (0.45 + i * 0.03);
    const anchorY = (ag.y / 100) * vh + parY * (0.45 + i * 0.03);
    const dx = anchorX - dispX;
    const dy = anchorY - facetY;
    const len = Math.hypot(dx, dy) || 1;
    const maxLen = (1.18 * vw - dispX) / Math.max(0.18, dx / len);
    const rayX = dispX + (dx / len) * maxLen * prog;
    const rayY = facetY + (dy / len) * maxLen * prog;
    if (rayX < dispX) continue;

    const hoverBoost = 1 + (hoverWeights[i] ?? 0) * 0.55;
    const grad = ctx.createLinearGradient(dispX, facetY, rayX, rayY);
    grad.addColorStop(0, "rgba(255, 255, 255, 0.85)");
    grad.addColorStop(
      0.25,
      `rgba(${ag.glowRgba}, ${Math.min(0.95, (isLight ? 0.34 : 0.48) * hoverBoost)})`,
    );
    grad.addColorStop(1, "transparent");
    ctx.strokeStyle = grad;
    ctx.lineWidth = Math.max(10, vh * 0.032) * hoverBoost;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(dispX, facetY);
    ctx.lineTo(rayX, rayY);
    ctx.stroke();

    ctx.strokeStyle = isLight ? `rgba(${ag.glowRgba}, 0.62)` : "rgba(255, 255, 255, 0.65)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(dispX, facetY);
    ctx.lineTo(rayX, rayY);
    ctx.stroke();
  }

  const radius = Math.min(vw, vh) * 0.165;
  const rotAngle = 0.06 + (reducedMotion ? 0 : Math.sin(timeSec * 0.42) * 0.04);
  const v = stars.triVerts;
  v[0] = pCenterX + Math.cos(-Math.PI / 2 + rotAngle) * radius;
  v[1] = pCenterY + Math.sin(-Math.PI / 2 + rotAngle) * radius;
  v[2] = pCenterX + Math.cos(Math.PI / 6 + rotAngle) * radius;
  v[3] = pCenterY + Math.sin(Math.PI / 6 + rotAngle) * radius;
  v[4] = pCenterX + Math.cos((5 * Math.PI) / 6 + rotAngle) * radius;
  v[5] = pCenterY + Math.sin((5 * Math.PI) / 6 + rotAngle) * radius;

  traceRoundedTriangle(ctx, v, radius * 0.22);
  const bodyGrad = ctx.createLinearGradient(
    pCenterX - radius,
    pCenterY - radius,
    pCenterX + radius,
    pCenterY + radius,
  );
  if (isLight) {
    bodyGrad.addColorStop(0, "rgba(255, 255, 255, 0.84)");
    bodyGrad.addColorStop(0.55, "rgba(191, 219, 254, 0.56)");
    bodyGrad.addColorStop(1, "rgba(199, 210, 254, 0.72)");
  } else {
    bodyGrad.addColorStop(0, "rgba(186, 230, 253, 0.34)");
    bodyGrad.addColorStop(0.5, "rgba(56, 189, 248, 0.18)");
    bodyGrad.addColorStop(1, "rgba(168, 85, 247, 0.30)");
  }
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  const rimGrad = ctx.createLinearGradient(
    pCenterX - radius,
    pCenterY - radius,
    pCenterX + radius,
    pCenterY + radius,
  );
  rimGrad.addColorStop(0, isLight ? "rgba(37, 99, 235, 0.75)" : "rgba(224, 242, 254, 0.92)");
  rimGrad.addColorStop(0.5, "rgba(56, 189, 248, 0.78)");
  rimGrad.addColorStop(1, "rgba(192, 132, 252, 0.82)");
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  ctx.restore();
}

const stageDisposers = new WeakMap<HTMLElement, () => void>();
let activeSignatureController: SignatureSplashController | null = null;
let activeSignaturePromise: Promise<void> | null = null;

function disposeBootSplashRuntime(splash: HTMLElement | null): void {
  if (activeSignatureController !== null) {
    const sigCtrl = activeSignatureController;
    activeSignatureController = null;
    activeSignaturePromise = null;
    try {
      sigCtrl.stop({ restoreBrand: true });
    } catch {}
  }
  if (typeof window !== "undefined" && typeof window.__pmxSigBootStopColdWriter === "function") {
    const stopColdWriter = window.__pmxSigBootStopColdWriter;
    window.__pmxSigBootStopColdWriter = undefined;
    try {
      stopColdWriter();
    } catch {}
  }
  if (splash) {
    const disposer = stageDisposers.get(splash);
    if (disposer) {
      stageDisposers.delete(splash);
      try {
        disposer();
      } catch {}
    }
  }
  if (typeof window !== "undefined" && typeof window.__pmxBootSplashDispose === "function") {
    const coldStartDispose = window.__pmxBootSplashDispose;
    window.__pmxBootSplashDispose = undefined;
    try {
      coldStartDispose();
    } catch {}
  }
  setBootBrandPendingState(false, false);
  setBootSplashActiveFlag(false);
}

export function mountPrismuxBootStage(root: HTMLElement): () => void {
  if (typeof window === "undefined" || typeof root.querySelector !== "function") {
    return () => {};
  }

  const ownsWorkbenchFreeze =
    typeof root.closest !== "function" ? true : root.closest("#root") === null;
  if (ownsWorkbenchFreeze) {
    setBootSplashActiveFlag(true);
  }

  const glCanvas = root.querySelector<HTMLCanvasElement>("#pmx-gl-canvas");
  const fgCanvas = root.querySelector<HTMLCanvasElement>("#pmx-fg-canvas");
  const brandLockup = root.querySelector<HTMLElement>(
    '#pmx-brand-lockup, [data-pmx-brand-lockup="true"]',
  );
  const agentEls = Array.from(root.querySelectorAll<HTMLElement>(".pmx-agent"));
  const fgCtx = fgCanvas?.getContext?.("2d", { alpha: true }) ?? null;

  // Pre-cache DOM numeric attributes to avoid per-frame DOM reads / parseFloat.
  const agentDepths = new Float32Array(agentEls.length);
  for (let i = 0; i < agentEls.length; i++) {
    const depth = Number.parseFloat(agentEls[i]?.dataset?.depth || "0.6");
    agentDepths[i] = Number.isFinite(depth) ? depth : 0.6;
  }

  let disposed = false;
  let playbackStarted = false;
  let rafId = 0;
  let warmupTimer: ReturnType<typeof setTimeout> | null = null;
  let vw = window.innerWidth || 1280;
  let vh = window.innerHeight || 800;
  let glDpr = 1;
  let fgDpr = 1;
  let startTime = nowMs();
  let lastFrame = startTime;
  let simElapsed = 0;
  let simTime = startTime / 1000;

  const mediaQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  let reducedMotion = Boolean(mediaQuery?.matches);
  let isLight =
    typeof document !== "undefined" ? !document.documentElement.classList.contains("dark") : false;
  let hoveredIdx = -1;
  const hoverWeights = new Float32Array(8);
  let targetMx = 0;
  let targetMy = 0;
  let mx = 0;
  let my = 0;
  let lastAppliedParX = 0;
  let lastAppliedParY = 0;

  // Pre-allocated Structure-of-Arrays TypedArray particle pools (0 per-frame GC).
  const rand = createMulberry32(20261129);
  const INCOMING_COUNT = 24;
  const inT = new Float32Array(INCOMING_COUNT);
  const inSpeed = new Float32Array(INCOMING_COUNT);
  const inSpread = new Float32Array(INCOMING_COUNT);
  const inSize = new Float32Array(INCOMING_COUNT);
  for (let i = 0; i < INCOMING_COUNT; i++) {
    inT[i] = rand();
    inSpeed[i] = 0.42 + rand() * 0.45;
    inSpread[i] = (rand() - 0.5) * 0.009;
    inSize[i] = 0.8 + rand() * 1.4;
    void rand();
  }

  const MOTE_COUNT = 112;
  const moteBeamIdx = new Uint8Array(MOTE_COUNT);
  const moteT = new Float32Array(MOTE_COUNT);
  const moteSpeed = new Float32Array(MOTE_COUNT);
  const moteSpread = new Float32Array(MOTE_COUNT);
  const moteSize = new Float32Array(MOTE_COUNT);
  const moteStar = new Uint8Array(MOTE_COUNT);
  const motePhase = new Float32Array(MOTE_COUNT);
  for (let i = 0; i < MOTE_COUNT; i++) {
    moteBeamIdx[i] = i % PRISMUX_BOOT_AGENTS.length;
    moteT[i] = 0.04 + rand() * 0.94;
    moteSpeed[i] = 0.065 + rand() * 0.11;
    moteSpread[i] = (rand() - 0.5) * 0.036;
    moteSize[i] = 0.85 + rand() * 2.1;
    moteStar[i] = rand() > 0.78 ? 1 : 0;
    motePhase[i] = rand() * Math.PI * 2;
  }

  const STAR_COUNT = 84;
  const fallbackStars: FallbackStarBuffers = {
    count: STAR_COUNT,
    x: new Float32Array(STAR_COUNT),
    y: new Float32Array(STAR_COUNT),
    r: new Float32Array(STAR_COUNT),
    phase: new Float32Array(STAR_COUNT),
    glint: new Uint8Array(STAR_COUNT),
    triVerts: new Float64Array(6),
  };
  for (let i = 0; i < STAR_COUNT; i++) {
    fallbackStars.x[i] = rand();
    fallbackStars.y[i] = rand();
    fallbackStars.r[i] = 0.7 + rand() * 1.4;
    fallbackStars.glint[i] = rand() > 0.88 ? 1 : 0;
    fallbackStars.phase[i] = rand() * Math.PI * 2;
  }

  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let vsShader: WebGLShader | null = null;
  let fsShader: WebGLShader | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let glOk = false;
  let uniforms: {
    res: WebGLUniformLocation | null;
    time: WebGLUniformLocation | null;
    elapsed: WebGLUniformLocation | null;
    mouse: WebGLUniformLocation | null;
    light: WebGLUniformLocation | null;
    reduced: WebGLUniformLocation | null;
    beams: WebGLUniformLocation | null;
    colors: WebGLUniformLocation | null;
    lcolors: WebGLUniformLocation | null;
  } | null = null;

  const beamsArr = new Float32Array(32);
  const colsArr = new Float32Array(24);
  const lcolsArr = new Float32Array(24);
  for (let i = 0; i < PRISMUX_BOOT_AGENTS.length; i++) {
    const ag = PRISMUX_BOOT_AGENTS[i]!;
    beamsArr[i * 4 + 0] = ag.x / 100;
    beamsArr[i * 4 + 1] = ag.y / 100;
    beamsArr[i * 4 + 2] = ag.beamDelay;
    colsArr[i * 3 + 0] = ag.rgbVec[0];
    colsArr[i * 3 + 1] = ag.rgbVec[1];
    colsArr[i * 3 + 2] = ag.rgbVec[2];
    lcolsArr[i * 3 + 0] = ag.lightVec[0];
    lcolsArr[i * 3 + 1] = ag.lightVec[1];
    lcolsArr[i * 3 + 2] = ag.lightVec[2];
  }

  const initWebGL2 = (): boolean => {
    if (!glCanvas) return false;
    try {
      gl = glCanvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        powerPreference: "high-performance",
      });
    } catch {
      gl = null;
    }
    if (!gl) return false;
    const context = gl;

    const compile = (type: number, src: string): WebGLShader | null => {
      const shader = context.createShader(type);
      if (!shader) return null;
      context.shaderSource(shader, src);
      context.compileShader(shader);
      if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) {
        context.deleteShader(shader);
        return null;
      }
      return shader;
    };

    vsShader = compile(context.VERTEX_SHADER, PRISMUX_BOOT_VS_SRC);
    fsShader = compile(context.FRAGMENT_SHADER, PRISMUX_BOOT_FS_SRC);
    if (!vsShader || !fsShader) return false;

    program = context.createProgram();
    if (!program) return false;
    context.attachShader(program, vsShader);
    context.attachShader(program, fsShader);
    context.linkProgram(program);
    if (!context.getProgramParameter(program, context.LINK_STATUS)) {
      return false;
    }

    vao = context.createVertexArray();
    context.useProgram(program);
    context.bindVertexArray(vao);
    uniforms = {
      res: context.getUniformLocation(program, "u_res"),
      time: context.getUniformLocation(program, "u_time"),
      elapsed: context.getUniformLocation(program, "u_elapsed"),
      mouse: context.getUniformLocation(program, "u_mouse"),
      light: context.getUniformLocation(program, "u_light"),
      reduced: context.getUniformLocation(program, "u_reduced"),
      beams: context.getUniformLocation(program, "u_beams"),
      colors: context.getUniformLocation(program, "u_colors"),
      lcolors: context.getUniformLocation(program, "u_lcolors"),
    };
    // Upload static agent palette uniforms once after linking.
    context.uniform3fv(uniforms.colors, colsArr);
    context.uniform3fv(uniforms.lcolors, lcolsArr);
    return true;
  };

  glOk = initWebGL2();
  const fallbackCtx = !glOk ? (glCanvas?.getContext?.("2d", { alpha: false }) ?? null) : null;

  const resize = () => {
    vw = window.innerWidth || 1280;
    vh = window.innerHeight || 800;
    const rawDpr = window.devicePixelRatio || 1;
    glDpr = Math.min(rawDpr, PRISMUX_BOOT_SPLASH_MAX_GL_DPR);
    fgDpr = Math.min(rawDpr, PRISMUX_BOOT_SPLASH_MAX_DPR);

    if (glCanvas) {
      glCanvas.width = Math.round(vw * glDpr);
      glCanvas.height = Math.round(vh * glDpr);
      glCanvas.style.width = `${vw}px`;
      glCanvas.style.height = `${vh}px`;
      if (glOk && gl) {
        gl.viewport(0, 0, glCanvas.width, glCanvas.height);
      }
    }
    if (fgCanvas) {
      fgCanvas.width = Math.round(vw * fgDpr);
      fgCanvas.height = Math.round(vh * fgDpr);
      fgCanvas.style.width = `${vw}px`;
      fgCanvas.style.height = `${vh}px`;
    }
  };

  const renderForegroundFX = (
    elapsed: number,
    timeSec: number,
    dt: number,
    parX: number,
    parY: number,
  ) => {
    if (!fgCtx) return;
    if (!reducedMotion && elapsed < 0.14) return;

    fgCtx.setTransform(fgDpr, 0, 0, fgDpr, 0, 0);
    fgCtx.clearRect(0, 0, vw, vh);
    fgCtx.save();
    fgCtx.globalCompositeOperation = isLight ? "source-over" : "screen";

    const asp = vw / Math.max(1, vh);
    const pCenterPxX = PRISMUX_BOOT_PRISM_X * vw + parX * 0.45;
    const pCenterPxY = PRISMUX_BOOT_PRISM_Y * vh + parY * 0.45;

    const inProg = reducedMotion ? 1 : clamp01(Math.max(0, elapsed - 0.14) / 0.68);
    if (inProg > 0.08) {
      const startX = -0.04 * vw + parX * 0.22;
      const startY = (PRISMUX_BOOT_PRISM_Y + 0.042) * vh + parY * 0.22;
      const endX = pCenterPxX - (0.088 / asp) * vw;
      const endY = pCenterPxY + 0.008 * vh;
      const inAlphaScale = inProg * (isLight ? 0.42 : 0.82);
      fgCtx.fillStyle = isLight ? "#E0F2FE" : "#FFFFFF";
      for (let i = 0; i < INCOMING_COUNT; i++) {
        let t = inT[i]!;
        if (!reducedMotion) {
          t += inSpeed[i]! * dt;
          if (t > 1) t -= 1;
          inT[i] = t;
        }
        if (t > inProg) continue;
        const px = startX + (endX - startX) * t;
        const py = startY + (endY - startY) * t + inSpread[i]! * vh;
        fgCtx.globalAlpha = Math.sin(clamp01(t) * Math.PI) * inAlphaScale;
        fgCtx.beginPath();
        fgCtx.arc(px, py, inSize[i]!, 0, Math.PI * 2);
        fgCtx.fill();
      }
    }

    const dispX = pCenterPxX + (0.068 / asp) * vw;
    const dispY = pCenterPxY - 0.004 * vh;
    const moteAlphaScale = isLight ? 0.56 : 0.82;

    for (let i = 0; i < MOTE_COUNT; i++) {
      const ag = PRISMUX_BOOT_AGENTS[moteBeamIdx[i]!]!;
      const bProg = reducedMotion ? 1 : clamp01((elapsed - ag.beamDelay) / 0.68);
      if (bProg <= 0.14) continue;

      let t = moteT[i]!;
      if (!reducedMotion) {
        t += moteSpeed[i]! * dt;
        if (t > 1) t = 0.02 + (t - 1);
        moteT[i] = t;
      }
      if (t > bProg) continue;

      const ax = (ag.x / 100) * vw + parX * ag.depth;
      const ay = (ag.y / 100) * vh + parY * ag.depth;
      const ex = dispX + (ax - dispX) * 1.48;
      const ey = dispY + (ay - dispY) * 1.48;
      const px = dispX + (ex - dispX) * t;
      const phase = motePhase[i]!;
      const py =
        dispY +
        (ey - dispY) * t +
        moteSpread[i]! * vh * (0.25 + t * 0.9) +
        Math.sin(timeSec * 1.8 + phase) * 5;
      if (px < dispX) continue;

      const fade = Math.sin(clamp01(t) * Math.PI) * bProg;
      const twinkle = 0.52 + 0.48 * Math.sin(timeSec * 4.2 + phase);
      const alpha = fade * twinkle * moteAlphaScale;

      if (moteStar[i] === 1) {
        drawFourPointStar(
          fgCtx,
          px,
          py,
          moteSize[i]! * 2.8,
          isLight ? ag.lightColor : "#ffffff",
          alpha,
        );
      } else {
        fgCtx.fillStyle = isLight ? ag.lightColor : ag.color;
        fgCtx.globalAlpha = alpha;
        fgCtx.beginPath();
        fgCtx.arc(px, py, moteSize[i]!, 0, Math.PI * 2);
        fgCtx.fill();
      }
    }

    fgCtx.restore();
  };

  const renderStageFrame = (
    elapsed: number,
    timeSec: number,
    dt: number,
    parX: number,
    parY: number,
  ) => {
    if (glOk && gl && program && uniforms && glCanvas) {
      gl.viewport(0, 0, glCanvas.width, glCanvas.height);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform2f(uniforms.res, glCanvas.width, glCanvas.height);
      gl.uniform1f(uniforms.time, timeSec);
      gl.uniform1f(uniforms.elapsed, elapsed);
      gl.uniform2f(uniforms.mouse, mx, my);
      gl.uniform1f(uniforms.light, isLight ? 1.0 : 0.0);
      gl.uniform1f(uniforms.reduced, reducedMotion ? 1.0 : 0.0);
      for (let i = 0; i < 8; i++) {
        beamsArr[i * 4 + 3] = hoverWeights[i] ?? 0;
      }
      gl.uniform4fv(uniforms.beams, beamsArr);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } else if (fallbackCtx) {
      renderCanvas2DFallback(
        fallbackCtx,
        fallbackStars,
        vw,
        vh,
        glDpr,
        elapsed,
        timeSec,
        parX,
        parY,
        isLight,
        reducedMotion,
        hoverWeights,
      );
    }

    renderForegroundFX(elapsed, timeSec, dt, parX, parY);
  };

  const tick = (now: number) => {
    if (disposed) return;
    const rawDtMs = now - lastFrame;
    const dtMs = Math.min(Math.max(rawDtMs, 1), PRISMUX_BOOT_SPLASH_MAX_DT_MS);
    const dt = dtMs / 1000;
    lastFrame = now;
    simElapsed += dt;
    simTime += dt;

    const parallaxStep = Math.min(1, dt * 8);
    mx += (targetMx - mx) * parallaxStep;
    my += (targetMy - my) * parallaxStep;
    const parX = mx * 16;
    const parY = my * 12;

    const hoverStep = Math.min(1, dt * 10);
    for (let i = 0; i < 8; i++) {
      const target = hoveredIdx === i ? 1.0 : 0.0;
      hoverWeights[i] = (hoverWeights[i] ?? 0) + (target - (hoverWeights[i] ?? 0)) * hoverStep;
    }

    // Avoid per-frame DOM style mutations when cursor parallax is stationary.
    if (Math.abs(parX - lastAppliedParX) > 0.04 || Math.abs(parY - lastAppliedParY) > 0.04) {
      lastAppliedParX = parX;
      lastAppliedParY = parY;
      if (brandLockup) {
        brandLockup.style.setProperty("--px", `${(parX * 0.18).toFixed(2)}px`);
        brandLockup.style.setProperty("--py", `${(parY * 0.18).toFixed(2)}px`);
      }
      for (let i = 0; i < agentEls.length; i++) {
        const el = agentEls[i]!;
        const depth = agentDepths[i] ?? 0.6;
        el.style.setProperty("--px", `${(parX * depth).toFixed(2)}px`);
        el.style.setProperty("--py", `${(parY * depth).toFixed(2)}px`);
      }
    }

    renderStageFrame(simElapsed, simTime, dt, parX, parY);
    if (!disposed && typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const handlePointerMove = (e: PointerEvent) => {
    targetMx = (e.clientX / Math.max(1, vw) - 0.5) * 2;
    targetMy = (e.clientY / Math.max(1, vh) - 0.5) * 2;
  };

  const handleContextLost = (e: Event) => {
    e.preventDefault();
    glOk = false;
  };

  const handleMotionChange = (e: MediaQueryListEvent) => {
    reducedMotion = e.matches;
    root.classList.toggle("is-reduced-motion", reducedMotion);
  };

  const agentCleanupHandlers: Array<() => void> = [];
  agentEls.forEach((el, idx) => {
    const onEnter = () => {
      hoveredIdx = idx;
    };
    const onLeave = () => {
      if (hoveredIdx === idx) hoveredIdx = -1;
    };
    el.addEventListener("pointerenter", onEnter);
    el.addEventListener("pointerleave", onLeave);
    agentCleanupHandlers.push(() => {
      el.removeEventListener("pointerenter", onEnter);
      el.removeEventListener("pointerleave", onLeave);
    });
  });

  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("pointermove", handlePointerMove, { passive: true });
  glCanvas?.addEventListener("webglcontextlost", handleContextLost);
  mediaQuery?.addEventListener?.("change", handleMotionChange);

  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver === "function" && typeof document !== "undefined") {
    themeObserver = new MutationObserver(() => {
      isLight = !document.documentElement.classList.contains("dark");
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  resize();
  if (reducedMotion) root.classList.add("is-reduced-motion");

  // 1-frame GPU pipeline warm-up BEFORE starting the 5s choreography clock.
  renderStageFrame(0, simTime, 0, 0, 0);

  const startPlaybackWithDoubleRaf = () => {
    if (disposed || playbackStarted) return;
    playbackStarted = true;
    if (warmupTimer !== null) {
      clearTimeout(warmupTimer);
      warmupTimer = null;
    }
    const activatePlayback = (frameNow?: number) => {
      if (disposed) return;
      startTime = nowMs();
      lastFrame = typeof frameNow === "number" && Number.isFinite(frameNow) ? frameNow : startTime;
      simElapsed = 0;
      simTime = startTime / 1000;
      if (root.id === PRISMUX_BOOT_SPLASH_ID) {
        window.__pmxBootSplashStartedAt = startTime;
      }
      if (root.dataset) {
        root.dataset.pmxSplashPlaying = "1";
      }
      root.classList.add("pmx-splash-playing");
      root.classList.add("is-ready");
      renderStageFrame(0, simTime, 0, 0, 0);
      if (!disposed && typeof window.requestAnimationFrame === "function") {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    if (typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(() => {
        if (disposed) return;
        rafId = window.requestAnimationFrame(activatePlayback);
      });
    } else {
      activatePlayback();
    }
  };

  // Pre-decode all 8 agent sprites & brand logo asynchronously into GPU texture cache
  // with a strict 350ms upper bound so cold start never stalls.
  const decodePromises: Array<Promise<unknown>> = [];
  if (!reducedMotion && typeof root.querySelectorAll === "function") {
    const imgs = root.querySelectorAll<HTMLImageElement>("img");
    for (const img of imgs) {
      if (img && "decoding" in img) {
        img.decoding = "async";
      }
      if (img && typeof img.decode === "function") {
        try {
          decodePromises.push(Promise.resolve(img.decode()).catch(() => undefined));
        } catch {}
      }
    }
  }

  if (decodePromises.length === 0) {
    startPlaybackWithDoubleRaf();
  } else {
    warmupTimer = setTimeout(() => {
      warmupTimer = null;
      startPlaybackWithDoubleRaf();
    }, PRISMUX_BOOT_SPLASH_WARMUP_MAX_MS);
    void Promise.allSettled(decodePromises).then(() => {
      startPlaybackWithDoubleRaf();
    });
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (warmupTimer !== null) {
      clearTimeout(warmupTimer);
      warmupTimer = null;
    }
    if (rafId && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (ownsWorkbenchFreeze) {
      setBootSplashActiveFlag(false);
    }
    window.removeEventListener("resize", resize);
    window.removeEventListener("pointermove", handlePointerMove);
    glCanvas?.removeEventListener("webglcontextlost", handleContextLost);
    mediaQuery?.removeEventListener?.("change", handleMotionChange);
    for (const off of agentCleanupHandlers) off();
    themeObserver?.disconnect();
    themeObserver = null;

    if (gl) {
      try {
        if (program) gl.deleteProgram(program);
        if (vsShader) gl.deleteShader(vsShader);
        if (fsShader) gl.deleteShader(fsShader);
        if (vao) gl.deleteVertexArray(vao);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {}
      gl = null;
      program = null;
      vsShader = null;
      fsShader = null;
      vao = null;
      uniforms = null;
      glOk = false;
    }
    if (glCanvas) {
      glCanvas.width = 0;
      glCanvas.height = 0;
    }
    if (fgCanvas) {
      fgCanvas.width = 0;
      fgCanvas.height = 0;
    }
  };

  stageDisposers.set(root, dispose);
  return dispose;
}

export interface PrismuxPrismLoaderProps {
  readonly text?: string;
  readonly className?: string;
  readonly ariaLabel?: string;
}

/**
 * Center-stage prism grating text scanner adapted from dexter-st/wicked-elephant-4 (MIT).
 * Used for both legacy minimal boot splash mode and standalone loader usage.
 */
export function PrismuxPrismLoader({
  text = PRISMUX_BOOT_SPLASH_TEXT,
  className,
  ariaLabel,
}: PrismuxPrismLoaderProps) {
  const entries = buildUniqueLetterEntries(text);
  const resolvedAriaLabel = ariaLabel ?? m(msg("Prismux loading"));
  return (
    <div
      className={cn("pmx-boot-loader-wrapper", className)}
      data-pmx-prism-loader="true"
      role="status"
      aria-label={resolvedAriaLabel}
    >
      {entries.map((entry) => (
        <span
          key={entry.key}
          className="pmx-boot-loader-letter"
          data-pmx-loader-letter={entry.letter}
          style={{ animationDelay: entry.delay }}
          aria-hidden="true"
        >
          {entry.letter === " " ? "\u00A0" : entry.letter}
        </span>
      ))}
      <div className="pmx-boot-loader-beam" data-pmx-loader-beam="true" aria-hidden="true" />
    </div>
  );
}

export interface PrismuxLogoCubeSpinnerProps {
  readonly size?: number;
  readonly logoSrc?: string;
  readonly className?: string;
  readonly ariaLabel?: string;
}

/**
 * 3D rotating translucent blue cube adapted from AqFox/young-dragon-29 (MIT)
 * with the Prismux emblem mapped onto all 6 faces and an inline prism SVG fallback.
 */
export function PrismuxLogoCubeSpinner({
  size = 44,
  logoSrc,
  className,
  ariaLabel,
}: PrismuxLogoCubeSpinnerProps) {
  const [logoFailed, setLogoFailed] = useState(false);
  const resolvedLogoSrc = logoSrc ?? resolvePrismuxLogoSrc();
  const resolvedAriaLabel = ariaLabel ?? m(msg("Prismux loading cube"));
  const cubeStyle = {
    "--pmx-cube-size": `${size}px`,
  } as CSSProperties;

  return (
    <div
      className={cn("pmx-boot-cube", className)}
      style={cubeStyle}
      data-pmx-logo-cube="true"
      role="img"
      aria-label={resolvedAriaLabel}
    >
      {PRISMUX_BOOT_CUBE_FACE_INDICES.map((faceIndex) => (
        <div
          key={faceIndex}
          className="pmx-boot-cube-face"
          data-pmx-cube-face={String(faceIndex)}
          aria-hidden="true"
        >
          {logoFailed ? (
            <PrismuxFallbackLogoSvg className="pmx-boot-cube-fallback" />
          ) : (
            <img
              className="pmx-boot-cube-logo"
              src={resolvedLogoSrc}
              alt=""
              aria-hidden="true"
              decoding="async"
              draggable={false}
              onError={() => setLogoFailed(true)}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export interface PrismuxBootSplashViewProps {
  readonly mode?: PrismuxBootSplashMode;
  readonly subtitle?: string;
  readonly cubeSize?: number;
  readonly logoSrc?: string;
  readonly leaving?: boolean;
  readonly className?: string;
  readonly ariaLabel?: string;
}

/**
 * 全屏 Prismux 开屏视图，支持两种模式：
 * - `"minimal"`（默认）：手写 `Prismux` 签名落墨 → WebGL Mipmap 烟雾模糊 → 左上角 Logo 汇聚 + 右下角 3D 立方体
 * - `"cinematic"`（开启开关时）：V4.2 WebGL2 棱镜星河 + 8 AI 娘演播 + 右下角 3D 立方体
 */
export function PrismuxBootSplashView({
  mode = "minimal",
  cubeSize = 44,
  logoSrc,
  leaving = false,
  className,
  ariaLabel,
}: PrismuxBootSplashViewProps) {
  const gt = useGT();
  const locale = useLocale();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const resolvedLogoSrc = logoSrc ?? resolvePrismuxLogoSrc();
  const resolvedAriaLabel = ariaLabel ?? gt("Prismux loading");
  const resolvedCubeAriaLabel = gt("Prismux loading cube");
  const resolvedSkipHint = resolveBootSplashSkipHint(locale);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- 管理开屏动画 WebGL/rAF 舞台生命周期，卸载时自动释放
  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    if (mode === "minimal") {
      const ctrl = mountMinimalSignatureSplash(el, {
        reducedMotion: prefersReducedMotion(),
      });
      return () => {
        ctrl.stop({ restoreBrand: true });
      };
    }
    return mountPrismuxBootStage(el);
  }, [mode]);

  if (mode === "minimal") {
    return (
      <div
        ref={overlayRef}
        className={cn("pmx-boot-splash-overlay", leaving && "pmx-boot-splash-leaving", className)}
        data-pmx-boot-splash="true"
        data-pmx-boot-splash-state={leaving ? "leaving" : "visible"}
        data-splash-mode="minimal"
        role="status"
        aria-label={resolvedAriaLabel}
      >
        <div className="pmx-sig-backdrop" data-pmx-sig-backdrop="true" aria-hidden="true">
          <div className="pmx-sig-grain" data-pmx-sig-grain="true" aria-hidden="true" />
        </div>
        <div className="pmx-sig-stage" data-pmx-sig-stage="true">
          <svg
            className="pmx-sig-svg"
            data-pmx-sig-svg="true"
            viewBox="0 0 1520 560"
            aria-hidden="true"
          />
        </div>
        <canvas className="pmx-sig-smoke" data-pmx-sig-smoke="true" aria-hidden="true" />
        <div className="pmx-sig-converge-layer" data-pmx-sig-converge="true" aria-hidden="true" />
        <div className="pmx-sig-skip-hint" data-pmx-sig-skip-hint="true">
          {resolvedSkipHint}
        </div>
        <div className="pmx-boot-cube-corner" data-pmx-boot-cube-corner="true">
          <PrismuxLogoCubeSpinner
            size={cubeSize}
            logoSrc={resolvedLogoSrc}
            ariaLabel={resolvedCubeAriaLabel}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={overlayRef}
      className={cn("pmx-boot-splash-overlay", leaving && "pmx-boot-splash-leaving", className)}
      data-pmx-boot-splash="true"
      data-pmx-boot-splash-state={leaving ? "leaving" : "visible"}
      data-splash-mode="cinematic"
      role="status"
      aria-label={resolvedAriaLabel}
    >
      <canvas id="pmx-gl-canvas" className="pmx-stage-canvas" aria-hidden="true" />

      <div className="pmx-agents-stage">
        {PRISMUX_BOOT_AGENTS.map((agent) => {
          const { enterX, enterY } = computeAgentEnterOffset(agent);
          const agentStyle = {
            "--ax": `${agent.x}%`,
            "--ay": `${agent.y}%`,
            "--ascale": agent.scale,
            "--az": agent.z,
            "--ac": agent.color,
            "--ac-light": agent.lightColor,
            "--ac-rgb": agent.glowRgba,
            "--delay": `${agent.revealDelay}s`,
            "--enter-x": enterX,
            "--enter-y": enterY,
            "--float-dur": `${agent.floatDur}s`,
            "--float-delay": `-${agent.floatPhase}s`,
            zIndex: agent.z,
          } as CSSProperties;
          return (
            <div
              key={agent.id}
              className="pmx-agent"
              data-agent-id={agent.id}
              data-depth={agent.depth}
              style={agentStyle}
            >
              <div className="pmx-agent-float">
                <div className="pmx-agent-sprite-wrap">
                  <img
                    className="pmx-agent-img"
                    src={resolveBootAgentSrc(agent.id)}
                    width={agent.width}
                    height={agent.height}
                    alt={agent.name}
                    decoding="async"
                    draggable={false}
                  />
                  <div className="pmx-agent-rim" aria-hidden="true" />
                </div>
                <div className="pmx-agent-pill" aria-hidden="true">
                  <span className="pmx-agent-pill-dot" />
                  <span className="pmx-agent-pill-name">{agent.name}</span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <canvas id="pmx-fg-canvas" className="pmx-stage-canvas" aria-hidden="true" />

      <header id="pmx-brand-lockup" className="pmx-brand-lockup" data-pmx-brand-lockup="true">
        <div className="pmx-brand-badge">
          <img
            className="pmx-brand-logo-img"
            src={resolvedLogoSrc}
            alt="Prismux"
            decoding="async"
            draggable={false}
          />
        </div>
        <div className="pmx-brand-text">
          <div className="pmx-brand-title-row">
            <h1 className="pmx-brand-wordmark">Prismux</h1>
          </div>
          <div className="pmx-brand-hairline" aria-hidden="true" />
        </div>
      </header>

      <div className="pmx-boot-skip-dock" data-pmx-boot-skip-dock="true">
        <div className="pmx-boot-progress-track" aria-hidden="true">
          <div className="pmx-boot-progress-fill" data-pmx-boot-progress-fill="true" />
        </div>
        <div className="pmx-boot-skip-hint" data-pmx-boot-skip-hint="true">
          {resolvedSkipHint}
        </div>
      </div>

      <div className="pmx-boot-cube-corner" data-pmx-boot-cube-corner="true">
        <PrismuxLogoCubeSpinner
          size={cubeSize}
          logoSrc={resolvedLogoSrc}
          ariaLabel={resolvedCubeAriaLabel}
        />
      </div>
    </div>
  );
}

let activeDelayTimer: ReturnType<typeof setTimeout> | null = null;
let activeRemoveTimer: ReturnType<typeof setTimeout> | null = null;
let activeManualSkipCleanup: (() => void) | null = null;

function clearManualSkipListeners(): void {
  if (activeManualSkipCleanup !== null) {
    const cleanup = activeManualSkipCleanup;
    activeManualSkipCleanup = null;
    try {
      cleanup();
    } catch {}
  }
}

function clearBootSplashTimers(): void {
  if (activeDelayTimer !== null) {
    clearTimeout(activeDelayTimer);
    activeDelayTimer = null;
  }
  if (activeRemoveTimer !== null) {
    clearTimeout(activeRemoveTimer);
    activeRemoveTimer = null;
  }
}

/**
 * 读取是否开启 AI 娘星河复杂开屏演播（默认 `false`，即默认播放极简手写签名-烟雾汇聚开屏）。
 */
export function readCinematicBootSplashPreference(): boolean {
  if (
    typeof document !== "undefined" &&
    document.documentElement?.dataset?.pmxCinematicBootSplash === "1"
  ) {
    return true;
  }
  if (typeof window !== "undefined") {
    if (window.__pmxCinematicBootSplash === true) {
      return true;
    }
    if (window.__pmxCinematicBootSplash === false) {
      return false;
    }
    try {
      const raw = window.localStorage?.getItem(PRISMUX_APPEARANCE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { enableCinematicBootSplash?: unknown };
        if (parsed && typeof parsed === "object" && parsed.enableCinematicBootSplash === true) {
          return true;
        }
      }
    } catch {}
  }
  return false;
}

/**
 * 读取极简开屏偏好（默认 `true` 表示极简签名开屏；开启 AI 娘星河开关时为 `false`）。
 */
export function readSkipBootSplashPreference(): boolean {
  return !readCinematicBootSplashPreference();
}

function bindManualSkipListeners(splash: HTMLElement): void {
  clearManualSkipListeners();
  if (typeof window === "undefined") return;

  const triggerSkip = () => {
    const current = document.getElementById(PRISMUX_BOOT_SPLASH_ID);
    if (!current || current.classList?.contains("pmx-boot-splash-leaving")) return;
    current.classList?.add("pmx-boot-splash-skipping");
    void dismissPrismuxBootSplash({
      minDisplayMs: 0,
      fadeDurationMs: prefersReducedMotion() ? 40 : PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS,
    });
  };

  const onClick = () => {
    triggerSkip();
  };
  const onKeyDown = (event: Event) => {
    const key = (event as KeyboardEvent).key;
    if (key === "Escape") {
      triggerSkip();
    }
  };

  splash.addEventListener?.("click", onClick);
  window.addEventListener?.("keydown", onKeyDown);
  activeManualSkipCleanup = () => {
    splash.removeEventListener?.("click", onClick);
    window.removeEventListener?.("keydown", onKeyDown);
  };
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export interface DismissBootSplashOptions {
  readonly minDisplayMs?: number;
  readonly fadeDurationMs?: number;
  readonly immediate?: boolean;
}

function notifyBootSplashComplete(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent(PRISMUX_BOOT_SPLASH_COMPLETE_EVENT));
    } catch {}
  }
}

function runMinimalSignatureHandoff(
  splash: HTMLElement,
  options: {
    readonly resumeStartedAtMs?: number | null;
    readonly reducedMotion?: boolean;
    readonly speed?: number;
  },
): Promise<void> {
  // 温和停止冷启动内联写字器（保留已绘制的 SVG 笔画以便无缝续播），且严禁提前解除 #root 与液态玻璃冻结！
  if (typeof window !== "undefined" && typeof window.__pmxSigBootStopColdWriter === "function") {
    const stopCold = window.__pmxSigBootStopColdWriter;
    window.__pmxSigBootStopColdWriter = undefined;
    try {
      stopCold();
    } catch {}
  }
  if (typeof window !== "undefined") {
    // 不直接调用冷启动 dispose（它会提前删掉 data-pmx-boot-splash-active="1"），统一交由后续阶段控制解冻
    window.__pmxBootSplashDispose = undefined;
  }
  setBootSplashActiveFlag(true);

  let resolvePromise: (() => void) | null = null;
  const donePromise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });

  const notifySplashRevealed = () => {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      try {
        window.dispatchEvent(new CustomEvent("prismux:boot-splash-revealed"));
      } catch {}
    }
  };

  const controller = mountMinimalSignatureSplash(splash, {
    resumeStartedAtMs: options.resumeStartedAtMs,
    reducedMotion: options.reducedMotion,
    speed: options.speed,
    onBeforeRevealWorkbench() {
      setBootSplashActiveFlag(false);
      notifySplashRevealed();
    },
    onComplete() {
      if (activeSignatureController === controller) {
        activeSignatureController = null;
        activeSignaturePromise = null;
      }
      clearManualSkipListeners();
      setBootSplashActiveFlag(false);
      notifySplashRevealed();
      setBootBrandPendingState(false, false);
      splash.remove();
      notifyBootSplashComplete();
      resolvePromise?.();
      resolvePromise = null;
    },
  });

  activeSignatureController = controller;
  activeSignaturePromise = donePromise;
  bindManualSkipListeners(splash);
  return donePromise;
}

/**
 * 退出并收尾 `#pmx-boot-splash`：
 * - 默认极简签名模式：无缝接管冷启动落笔，完成 WebGL 烟雾模糊并汇聚至左上角 Logo 后自然退场；
 * - AI 娘星河模式：保持 5s 演播（4.4s + 600ms 淡出），淡出前提前解冻 `#root`。
 */
export function dismissPrismuxBootSplash(options: DismissBootSplashOptions = {}): Promise<void> {
  if (typeof document === "undefined") {
    return Promise.resolve();
  }
  const splash = document.getElementById(PRISMUX_BOOT_SPLASH_ID);
  if (!splash) {
    clearBootSplashTimers();
    clearManualSkipListeners();
    disposeBootSplashRuntime(null);
    return Promise.resolve();
  }

  const isMinimalMode =
    splash.dataset?.splashMode === "minimal" ||
    (splash.dataset?.splashMode !== "cinematic" && !readCinematicBootSplashPreference());
  const reduced = prefersReducedMotion();

  if (isMinimalMode) {
    clearBootSplashTimers();
    if (options.immediate) {
      clearManualSkipListeners();
      disposeBootSplashRuntime(splash);
      splash.remove();
      notifyBootSplashComplete();
      return Promise.resolve();
    }
    const skipFadeMs =
      options.fadeDurationMs ?? (reduced ? 40 : PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS);

    // 若极简签名动画已在运行：手动跳过（minDisplayMs === 0）走极速退场，否则等待自然汇聚收官
    if (activeSignatureController !== null) {
      if (options.minDisplayMs === 0) {
        const promise = activeSignaturePromise ?? Promise.resolve();
        activeSignatureController.fastSkip(skipFadeMs);
        return promise;
      }
      return activeSignaturePromise ?? Promise.resolve();
    }

    // 若显式要求立即跳过（minDisplayMs === 0），直接快速淡出
    if (options.minDisplayMs === 0) {
      setBootSplashActiveFlag(false);
      setBootBrandPendingState(false, false);
      if (splash.dataset) {
        splash.dataset.pmxBootSplashState = "leaving";
      }
      splash.classList?.add("pmx-boot-splash-leaving");
      return new Promise<void>((resolve) => {
        activeRemoveTimer = setTimeout(() => {
          activeRemoveTimer = null;
          clearManualSkipListeners();
          disposeBootSplashRuntime(splash);
          splash.remove();
          notifyBootSplashComplete();
          resolve();
        }, skipFadeMs);
      });
    }

    // 冷启动首次接管：从 window.__pmxSigBootStartedAt 无缝续播并汇聚至左上角真实 Logo
    const coldStartedAt =
      typeof window !== "undefined" &&
      typeof window.__pmxSigBootStartedAt === "number" &&
      Number.isFinite(window.__pmxSigBootStartedAt)
        ? window.__pmxSigBootStartedAt
        : typeof window !== "undefined" &&
            typeof window.__pmxBootSplashStartedAt === "number" &&
            Number.isFinite(window.__pmxBootSplashStartedAt)
          ? window.__pmxBootSplashStartedAt
          : null;

    return runMinimalSignatureHandoff(splash, {
      resumeStartedAtMs: coldStartedAt,
      reducedMotion: reduced,
    });
  }

  clearBootSplashTimers();

  const minDisplayMs = options.immediate
    ? 0
    : (options.minDisplayMs ?? (reduced ? 180 : PRISMUX_BOOT_SPLASH_MIN_DURATION_MS));
  const fadeDurationMs = options.immediate
    ? 0
    : (options.fadeDurationMs ?? (reduced ? 120 : PRISMUX_BOOT_SPLASH_FADE_MS));

  const startedAt =
    typeof window !== "undefined" &&
    typeof window.__pmxBootSplashStartedAt === "number" &&
    Number.isFinite(window.__pmxBootSplashStartedAt)
      ? window.__pmxBootSplashStartedAt
      : null;
  const elapsed = startedAt !== null ? Math.max(0, nowMs() - startedAt) : minDisplayMs;
  const fadeStartTargetMs =
    fadeDurationMs > 0 && minDisplayMs >= fadeDurationMs
      ? minDisplayMs - fadeDurationMs
      : minDisplayMs;
  const remainingMs = Math.max(0, Math.round(fadeStartTargetMs - elapsed));

  return new Promise<void>((resolve) => {
    const finalizeRemoval = (node: HTMLElement) => {
      clearManualSkipListeners();
      disposeBootSplashRuntime(node);
      node.remove();
      notifyBootSplashComplete();
      resolve();
    };

    const startFadeOut = () => {
      activeDelayTimer = null;
      // Restore #root animations & liquid-glass blur BEFORE fade-out exposes the workbench.
      setBootSplashActiveFlag(false);
      const current = document.getElementById(PRISMUX_BOOT_SPLASH_ID);
      if (!current) {
        clearManualSkipListeners();
        disposeBootSplashRuntime(null);
        resolve();
        return;
      }
      if (fadeDurationMs <= 0) {
        finalizeRemoval(current);
        return;
      }
      if (current.dataset) {
        current.dataset.pmxBootSplashState = "leaving";
      }
      current.classList?.add("pmx-boot-splash-leaving");
      activeRemoveTimer = setTimeout(() => {
        activeRemoveTimer = null;
        finalizeRemoval(current);
      }, fadeDurationMs);
    };

    if (remainingMs <= 0) {
      startFadeOut();
    } else {
      bindManualSkipListeners(splash);
      activeDelayTimer = setTimeout(startFadeOut, remainingMs);
    }
  });
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function buildBootSplashElement(logoSrc: string, durationMs: number): HTMLDivElement {
  const overlay = document.createElement("div");
  overlay.id = PRISMUX_BOOT_SPLASH_ID;
  overlay.className = "pmx-boot-splash-overlay";
  overlay.dataset.pmxBootSplash = "true";
  overlay.dataset.pmxBootSplashState = "visible";
  overlay.dataset.pmxBootPreview = "true";
  overlay.dataset.splashMode = "cinematic";
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-label", m(msg("Prismux loading")));
  if (Number.isFinite(durationMs) && durationMs > 0) {
    overlay.style?.setProperty?.("--pmx-boot-duration-ms", `${Math.round(durationMs)}ms`);
  }

  const cubeAria = escapeHtmlAttr(m(msg("Prismux loading cube")));
  const skipHintText = escapeHtmlAttr(resolveBootSplashSkipHint());
  const escapedLogoSrc = escapeHtmlAttr(logoSrc);

  const agentsHtml = PRISMUX_BOOT_AGENTS.map((agent) => {
    const { enterX, enterY } = computeAgentEnterOffset(agent);
    const agentSrc = escapeHtmlAttr(resolveBootAgentSrc(agent.id));
    return (
      `<div class="pmx-agent" data-agent-id="${agent.id}" data-depth="${agent.depth}" style="--ax:${agent.x}%;--ay:${agent.y}%;--ascale:${agent.scale};--az:${agent.z};--ac:${agent.color};--ac-light:${agent.lightColor};--ac-rgb:${agent.glowRgba};--delay:${agent.revealDelay}s;--enter-x:${enterX};--enter-y:${enterY};--float-dur:${agent.floatDur}s;--float-delay:-${agent.floatPhase}s;z-index:${agent.z}">` +
      `<div class="pmx-agent-float">` +
      `<div class="pmx-agent-sprite-wrap">` +
      `<img class="pmx-agent-img" src="${agentSrc}" width="${agent.width}" height="${agent.height}" alt="${escapeHtmlAttr(agent.name)}" decoding="async" draggable="false" />` +
      `<div class="pmx-agent-rim" aria-hidden="true"></div>` +
      `</div>` +
      `<div class="pmx-agent-pill" aria-hidden="true"><span class="pmx-agent-pill-dot"></span><span class="pmx-agent-pill-name">${escapeHtmlAttr(agent.name)}</span></div>` +
      `</div>` +
      `</div>`
    );
  }).join("");

  const facesHtml = PRISMUX_BOOT_CUBE_FACE_INDICES.map(
    (faceIndex) =>
      `<div class="pmx-boot-cube-face" data-pmx-cube-face="${faceIndex}" aria-hidden="true">` +
      `<img class="pmx-boot-cube-logo" src="${escapedLogoSrc}" alt="" aria-hidden="true" decoding="async" draggable="false" />` +
      FALLBACK_SVG_MARKUP +
      `</div>`,
  ).join("");

  overlay.innerHTML =
    `<canvas id="pmx-gl-canvas" class="pmx-stage-canvas" aria-hidden="true"></canvas>` +
    `<div class="pmx-agents-stage">${agentsHtml}</div>` +
    `<canvas id="pmx-fg-canvas" class="pmx-stage-canvas" aria-hidden="true"></canvas>` +
    `<header id="pmx-brand-lockup" class="pmx-brand-lockup" data-pmx-brand-lockup="true">` +
    `<div class="pmx-brand-badge"><img class="pmx-brand-logo-img" src="${escapedLogoSrc}" alt="Prismux" decoding="async" draggable="false" /></div>` +
    `<div class="pmx-brand-text">` +
    `<div class="pmx-brand-title-row"><h1 class="pmx-brand-wordmark">Prismux</h1></div>` +
    `<div class="pmx-brand-hairline" aria-hidden="true"></div>` +
    `</div>` +
    `</header>` +
    `<div class="pmx-boot-skip-dock" data-pmx-boot-skip-dock="true">` +
    `<div class="pmx-boot-progress-track" aria-hidden="true"><div class="pmx-boot-progress-fill" data-pmx-boot-progress-fill="true"></div></div>` +
    `<div class="pmx-boot-skip-hint" data-pmx-boot-skip-hint="true">${skipHintText}</div>` +
    `</div>` +
    `<div class="pmx-boot-cube-corner" data-pmx-boot-cube-corner="true">` +
    `<div class="pmx-boot-cube" data-pmx-logo-cube="true" role="img" aria-label="${cubeAria}">` +
    facesHtml +
    `</div>` +
    `</div>`;

  overlay.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) {
        return;
      }
      if (target.classList.contains("pmx-boot-cube-logo")) {
        target.style.display = "none";
        const fallback = target.nextElementSibling;
        if (fallback instanceof Element) {
          fallback.removeAttribute("hidden");
        }
        return;
      }
      if (
        target.classList.contains("pmx-agent-img") ||
        target.classList.contains("pmx-brand-logo-img")
      ) {
        target.style.visibility = "hidden";
      }
    },
    true,
  );

  return overlay;
}

function buildMinimalSignatureSplashElement(logoSrc: string): HTMLDivElement {
  const overlay = document.createElement("div");
  overlay.id = PRISMUX_BOOT_SPLASH_ID;
  overlay.className = "pmx-boot-splash-overlay";
  overlay.dataset.pmxBootSplash = "true";
  overlay.dataset.pmxBootSplashState = "visible";
  overlay.dataset.pmxBootPreview = "true";
  overlay.dataset.splashMode = "minimal";
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-label", m(msg("Prismux loading")));

  const cubeAria = escapeHtmlAttr(m(msg("Prismux loading cube")));
  const skipHintText = escapeHtmlAttr(resolveBootSplashSkipHint());
  const escapedLogoSrc = escapeHtmlAttr(logoSrc);

  const facesHtml = PRISMUX_BOOT_CUBE_FACE_INDICES.map(
    (faceIndex) =>
      `<div class="pmx-boot-cube-face" data-pmx-cube-face="${faceIndex}" aria-hidden="true">` +
      `<img class="pmx-boot-cube-logo" src="${escapedLogoSrc}" alt="" aria-hidden="true" decoding="async" draggable="false" />` +
      FALLBACK_SVG_MARKUP +
      `</div>`,
  ).join("");

  overlay.innerHTML =
    `<div class="pmx-sig-backdrop" data-pmx-sig-backdrop="true" aria-hidden="true">` +
    `<div class="pmx-sig-grain" data-pmx-sig-grain="true" aria-hidden="true"></div>` +
    `</div>` +
    `<div class="pmx-sig-stage" data-pmx-sig-stage="true">` +
    `<svg class="pmx-sig-svg" data-pmx-sig-svg="true" viewBox="0 0 1520 560" aria-hidden="true"></svg>` +
    `</div>` +
    `<canvas class="pmx-sig-smoke" data-pmx-sig-smoke="true" aria-hidden="true"></canvas>` +
    `<div class="pmx-sig-converge-layer" data-pmx-sig-converge="true" aria-hidden="true"></div>` +
    `<div class="pmx-sig-skip-hint" data-pmx-sig-skip-hint="true">${skipHintText}</div>` +
    `<div class="pmx-boot-cube-corner" data-pmx-boot-cube-corner="true">` +
    `<div class="pmx-boot-cube" data-pmx-logo-cube="true" role="img" aria-label="${cubeAria}">` +
    facesHtml +
    `</div>` +
    `</div>`;

  overlay.addEventListener(
    "error",
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) return;
      if (target.classList.contains("pmx-boot-cube-logo")) {
        target.style.display = "none";
        const fallback = target.nextElementSibling;
        if (fallback instanceof Element) {
          fallback.removeAttribute("hidden");
        }
      }
    },
    true,
  );

  return overlay;
}

/**
 * 全屏重播开屏动画（`window.__prismuxShowBootSplash(durationMs?, mode?)`）：
 * - `mode === "minimal"`（或未传且当前为默认极简模式）：完整播放手写签名 → WebGL 烟雾模糊 → 左上角 Logo 汇聚；
 * - `mode === "cinematic"`（或未传且用户开启了 AI 娘星河开关）：播放 V4.2 5s AI 娘星河棱镜演播。
 * 传入 `durationMs === 0` 或 `Infinity` 时（仅对 cinematic 模式生效）保持常驻直至手动卸载。
 */
export function showPrismuxBootSplashPreview(
  durationMs?: number,
  mode?: PrismuxBootSplashMode,
): () => void {
  if (typeof document === "undefined" || !document.body) {
    return () => {};
  }
  clearBootSplashTimers();
  clearManualSkipListeners();
  const existing = document.getElementById(PRISMUX_BOOT_SPLASH_ID);
  disposeBootSplashRuntime(existing);
  existing?.remove();

  const resolvedMode: PrismuxBootSplashMode =
    mode ?? (readCinematicBootSplashPreference() ? "cinematic" : "minimal");

  if (resolvedMode === "minimal") {
    const overlay = buildMinimalSignatureSplashElement(resolvePrismuxLogoSrc());
    if (typeof window !== "undefined") {
      window.__pmxBootSplashStartedAt = nowMs();
      window.__pmxSigBootStartedAt = window.__pmxBootSplashStartedAt;
    }
    document.body.appendChild(overlay);
    const speed =
      typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0
        ? Math.max(0.35, Math.min(3, PRISMUX_SIGNATURE_TOTAL_DURATION_MS / durationMs))
        : 1;
    void runMinimalSignatureHandoff(overlay, {
      resumeStartedAtMs: null,
      reducedMotion: prefersReducedMotion(),
      speed,
    });
    return () => {
      void dismissPrismuxBootSplash({ immediate: true });
    };
  }

  const effectiveDurationMs = durationMs ?? PRISMUX_BOOT_SPLASH_DEFAULT_PREVIEW_MS;
  const overlay = buildBootSplashElement(resolvePrismuxLogoSrc(), effectiveDurationMs);
  if (typeof window !== "undefined") {
    window.__pmxBootSplashStartedAt = nowMs();
  }
  document.body.appendChild(overlay);
  mountPrismuxBootStage(overlay);
  bindManualSkipListeners(overlay);

  if (Number.isFinite(effectiveDurationMs) && effectiveDurationMs > 0) {
    void dismissPrismuxBootSplash({ minDisplayMs: effectiveDurationMs });
  }

  return () => {
    void dismissPrismuxBootSplash({ immediate: true });
  };
}

/**
 * Installs the verification preview hook on `window` and schedules smooth dismissal of the
 * cold-start `#pmx-boot-splash` right after React mounts its first frame.
 */
export function installPrismuxBootSplashLifecycle(): void {
  if (typeof window !== "undefined") {
    window.__prismuxShowBootSplash = showPrismuxBootSplashPreview;
  }
  const scheduleDismiss = () => {
    void dismissPrismuxBootSplash();
  };
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(() => {
      scheduleDismiss();
    });
  } else {
    scheduleDismiss();
  }
}
