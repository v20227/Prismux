// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeVM from "node:vm";
import { GTProvider, getTranslationsSnapshot, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { SUPPORTED_LOCALES } from "../i18n/locales";
import { setActiveLocale } from "../i18n/messages";
import {
  dismissPrismuxBootSplash,
  installPrismuxBootSplashLifecycle,
  mountPrismuxBootStage,
  PRISMUX_BOOT_AGENTS,
  PRISMUX_BOOT_CUBE_FACE_INDICES,
  PRISMUX_BOOT_FS_SRC,
  PRISMUX_BOOT_LETTER_DELAYS_SEC,
  PRISMUX_BOOT_PRISM_X,
  PRISMUX_BOOT_PRISM_Y,
  PRISMUX_BOOT_SPLASH_DEFAULT_PREVIEW_MS,
  PRISMUX_BOOT_SPLASH_FADE_MS,
  PRISMUX_BOOT_SPLASH_ID,
  PRISMUX_BOOT_SPLASH_LETTERS,
  PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS,
  PRISMUX_BOOT_SPLASH_MAX_DPR,
  PRISMUX_BOOT_SPLASH_MAX_DT_MS,
  PRISMUX_BOOT_SPLASH_MIN_DURATION_MS,
  PRISMUX_BOOT_SPLASH_SUBTITLE,
  PRISMUX_BOOT_SPLASH_WARMUP_MAX_MS,
  PrismuxBootSplashView,
  PrismuxLogoCubeSpinner,
  PrismuxPrismLoader,
  readCinematicBootSplashPreference,
  readSkipBootSplashPreference,
  resolveBootAgentSrc,
  resolveBootSplashSkipHint,
  resolvePrismuxLogoSrc,
  showPrismuxBootSplashPreview,
} from "./PrismuxBootSplash";
import {
  getPrismuxSignatureGeometry,
  measureTopLeftBrandTarget,
  mountMinimalSignatureSplash,
  PRISMUX_SIGNATURE_LETTERS,
  resolveSignatureIntroPalette,
} from "./prismuxSignatureIntro";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const WEB_ROOT = NodePath.resolve(__dirname, "../..");

function createMockDomEnvironment(options?: {
  readonly protocol?: string;
  readonly webgl2Supported?: boolean;
  readonly reducedMotion?: boolean;
}) {
  const nodesById = new Map<string, MockElement>();
  const windowListeners = new Map<string, Set<unknown>>();
  let rafCounter = 0;
  const activeRafIds = new Set<number>();

  class MockClassList {
    private readonly classes = new Set<string>();
    add(name: string) {
      this.classes.add(name);
    }
    remove(name: string) {
      this.classes.delete(name);
    }
    toggle(name: string, force?: boolean) {
      if (force === undefined) {
        if (this.classes.has(name)) this.classes.delete(name);
        else this.classes.add(name);
      } else if (force) {
        this.classes.add(name);
      } else {
        this.classes.delete(name);
      }
    }
    contains(name: string) {
      return this.classes.has(name);
    }
  }

  const webglSpy = {
    getContextCalls: vi.fn(),
    loseContext: vi.fn(),
    deleteProgram: vi.fn(),
    deleteShader: vi.fn(),
    deleteVertexArray: vi.fn(),
    drawArrays: vi.fn(),
    uniform1f: vi.fn(),
    uniform3fv: vi.fn(),
  };
  const canvas2dSpy = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    globalCompositeOperation: "source-over",
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
  };

  class MockElement {
    id = "";
    className = "";
    innerHTML = "";
    textContent = "";
    width = 0;
    height = 0;
    style: Record<string, unknown> & { setProperty: (k: string, v: string) => void } =
      Object.assign({} as Record<string, unknown>, { setProperty: vi.fn() });
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    classList = new MockClassList();
    children: MockElement[] = [];
    removed = false;
    listeners = new Map<string, Set<unknown>>();

    setAttribute(name: string, value: string) {
      this.attributes.set(name, value);
      if (name === "src") {
        this.attributes.set("src", value);
      }
    }
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }
    addEventListener(type: string, fn: unknown) {
      let set = this.listeners.get(type);
      if (!set) {
        set = new Set();
        this.listeners.set(type, set);
      }
      set.add(fn);
    }
    removeEventListener(type: string, fn: unknown) {
      this.listeners.get(type)?.delete(fn);
    }
    appendChild(child: MockElement) {
      this.children.push(child);
      if (child.id) nodesById.set(child.id, child);
      return child;
    }
    prepend(child: MockElement) {
      this.children.unshift(child);
      if (child.id) nodesById.set(child.id, child);
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 };
    }
    remove() {
      this.removed = true;
      if (this.id && nodesById.get(this.id) === this) {
        nodesById.delete(this.id);
      }
      const idx = body.children.indexOf(this);
      if (idx >= 0) body.children.splice(idx, 1);
    }
    querySelector(selector: string): MockElement | null {
      return this.querySelectorAll(selector)[0] ?? null;
    }
    querySelectorAll(selector: string): MockElement[] {
      if (selector === "#pmx-gl-canvas") return [glCanvas];
      if (selector === "#pmx-fg-canvas") return [fgCanvas];
      if (selector.includes("pmx-brand-lockup")) return [brandLockup];
      if (selector === ".pmx-agents-stage") return [agentsStageEl];
      if (selector === ".pmx-boot-skip-dock") return [skipDockEl];
      if (selector === '[data-pmx-prism-loader="true"]') return [prismLoaderEl];
      if (selector === '[data-pmx-sig-backdrop="true"]') return [sigBackdropEl];
      if (selector === '[data-pmx-sig-grain="true"]') return [sigGrainEl];
      if (selector === '[data-pmx-sig-stage="true"]') return [sigStageEl];
      if (selector === '[data-pmx-sig-svg="true"]') return [sigSvgEl];
      if (selector === '[data-pmx-sig-smoke="true"]') return [sigSmokeEl];
      if (selector === '[data-pmx-sig-converge="true"]') return [sigConvergeEl];
      if (selector === '[data-pmx-sig-skip-hint="true"]') return [sigSkipHintEl];
      if (selector === '[data-pmx-boot-cube-corner="true"]') return [cubeCornerEl];
      if (selector === "path") return this === sigSvgEl ? sigSvgEl.children : [];
      if (selector === '[data-pmx-boot-subtitle="true"]') return [subtitleEl];
      if (selector === '[data-pmx-boot-skip-hint="true"]') return [skipHintEl];
      if (selector === '[data-pmx-logo-cube="true"]') return [cubeEl];
      if (selector === ".pmx-agent") return agentEls;
      if (selector === "img") return imgEls;
      return [];
    }
    getContext(kind: string) {
      if (kind === "webgl2") {
        webglSpy.getContextCalls();
        if (options?.webgl2Supported === false) return null;
        return {
          VERTEX_SHADER: 1,
          FRAGMENT_SHADER: 2,
          COMPILE_STATUS: 3,
          LINK_STATUS: 4,
          TRIANGLE_STRIP: 5,
          createShader: () => ({}),
          shaderSource: vi.fn(),
          compileShader: vi.fn(),
          getShaderParameter: () => true,
          deleteShader: webglSpy.deleteShader,
          createProgram: () => ({}),
          attachShader: vi.fn(),
          linkProgram: vi.fn(),
          getProgramParameter: () => true,
          deleteProgram: webglSpy.deleteProgram,
          createVertexArray: () => ({}),
          bindVertexArray: vi.fn(),
          deleteVertexArray: webglSpy.deleteVertexArray,
          getUniformLocation: (_prog: unknown, name: string) => name,
          viewport: vi.fn(),
          useProgram: vi.fn(),
          uniform2f: vi.fn(),
          uniform1f: webglSpy.uniform1f,
          uniform4fv: vi.fn(),
          uniform3fv: webglSpy.uniform3fv,
          drawArrays: webglSpy.drawArrays,
          getExtension: (name: string) =>
            name === "WEBGL_lose_context" ? { loseContext: webglSpy.loseContext } : null,
        };
      }
      if (kind === "2d") return canvas2dSpy;
      return null;
    }
  }

  const body = new MockElement();
  const glCanvas = new MockElement();
  glCanvas.id = "pmx-gl-canvas";
  const fgCanvas = new MockElement();
  fgCanvas.id = "pmx-fg-canvas";
  const brandLockup = new MockElement();
  brandLockup.id = "pmx-brand-lockup";
  const agentsStageEl = new MockElement();
  const skipDockEl = new MockElement();
  const prismLoaderEl = new MockElement();
  const sigBackdropEl = new MockElement();
  const sigGrainEl = new MockElement();
  const sigStageEl = new MockElement();
  const sigSvgEl = new MockElement();
  const sigSmokeEl = new MockElement();
  const sigConvergeEl = new MockElement();
  const sigSkipHintEl = new MockElement();
  const cubeCornerEl = new MockElement();
  const subtitleEl = new MockElement();
  subtitleEl.textContent = PRISMUX_BOOT_SPLASH_SUBTITLE;
  const skipHintEl = new MockElement();
  skipHintEl.textContent = "Click or press Esc to skip";
  const cubeEl = new MockElement();
  const agentEls = PRISMUX_BOOT_AGENTS.map((ag) => {
    const el = new MockElement();
    el.dataset.agentId = ag.id;
    el.dataset.depth = String(ag.depth);
    return el;
  });
  const logoImg = new MockElement();
  logoImg.setAttribute("src", "/prismux-logo.png");
  const agentImgs = PRISMUX_BOOT_AGENTS.map((ag) => {
    const img = new MockElement();
    img.setAttribute("src", `/boot-agents/${ag.id}.webp`);
    return img;
  });
  const imgEls = [logoImg, ...agentImgs];

  const docElement = new MockElement();
  docElement.classList.add("dark");

  const registerElementIds = (el: MockElement) => {
    if (el.id) nodesById.set(el.id, el);
  };

  nodesById.set("pmx-gl-canvas", glCanvas);
  nodesById.set("pmx-fg-canvas", fgCanvas);
  nodesById.set("pmx-brand-lockup", brandLockup);

  const doc = {
    body,
    documentElement: docElement,
    createElement: () => new MockElement(),
    createElementNS: () => new MockElement(),
    getElementById: (id: string) => nodesById.get(id) ?? null,
    querySelector: (selector: string) => {
      if (selector.includes("data-pmx-boot-subtitle")) {
        return nodesById.has(PRISMUX_BOOT_SPLASH_ID) ? subtitleEl : null;
      }
      return null;
    },
    querySelectorAll: () => [],
  };

  const storageMap = new Map<string, string>();
  const localStorageMock = {
    getItem: (key: string) => storageMap.get(key) ?? null,
    setItem: (key: string, val: string) => {
      storageMap.set(key, String(val));
    },
    removeItem: (key: string) => {
      storageMap.delete(key);
    },
  };

  const activeRafTimers = new Map<number, ReturnType<typeof setTimeout>>();

  const win: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    location: { protocol: string };
    localStorage: typeof localStorageMock;
    desktopBridge?: { getSystemLocale: () => string };
    __pmxCinematicBootSplash?: boolean;
    __pmxSkipBootSplash?: boolean;
    __pmxSigBootStartedAt?: number;
    __pmxSigBootStopColdWriter?: () => void;
    __pmxBootSplashStartedAt?: number;
    __pmxBootSplashDispose?: () => void;
    __prismuxShowBootSplash?: (durationMs?: number, mode?: "cinematic" | "minimal") => () => void;
    matchMedia: (query?: string) => {
      matches: boolean;
      addEventListener: ReturnType<typeof vi.fn>;
      removeEventListener: ReturnType<typeof vi.fn>;
    };
    requestAnimationFrame: (cb: (t: number) => void) => number;
    cancelAnimationFrame: (id: number) => void;
    addEventListener: (type: string, fn: unknown) => void;
    removeEventListener: (type: string, fn: unknown) => void;
  } = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { protocol: options?.protocol ?? "http:" },
    localStorage: localStorageMock,
    matchMedia: (query?: string) => ({
      matches:
        Boolean(options?.reducedMotion) && (!query || query.includes("prefers-reduced-motion")),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
    requestAnimationFrame: (cb: (t: number) => void) => {
      rafCounter += 1;
      const id = rafCounter;
      activeRafIds.add(id);
      const timer = setTimeout(() => {
        activeRafTimers.delete(id);
        activeRafIds.delete(id);
        cb(id * 16);
      }, 16);
      activeRafTimers.set(id, timer);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      activeRafIds.delete(id);
      const timer = activeRafTimers.get(id);
      if (timer !== undefined) {
        clearTimeout(timer);
        activeRafTimers.delete(id);
      }
    },
    addEventListener: (type: string, fn: unknown) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: unknown) => {
      windowListeners.get(type)?.delete(fn);
    },
  };

  return {
    doc,
    body,
    nodesById,
    win,
    localStorageMock,
    storageMap,
    glCanvas,
    fgCanvas,
    brandLockup,
    agentsStageEl,
    skipDockEl,
    prismLoaderEl,
    sigBackdropEl,
    sigStageEl,
    sigSvgEl,
    sigSmokeEl,
    sigConvergeEl,
    sigSkipHintEl,
    cubeCornerEl,
    subtitleEl,
    skipHintEl,
    cubeEl,
    imgEls,
    agentImgs,
    webglSpy,
    canvas2dSpy,
    windowListeners,
    activeRafIds,
    MockElement,
    registerElementIds,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setActiveLocale("en");
});

describe("PrismuxBootSplash V4.2 composition, i18n, MIT attribution & lifecycle", () => {
  it("preserves both dexter-st and AqFox MIT copyright headers across index.html, css, and tsx", () => {
    const files = [
      NodePath.join(WEB_ROOT, "index.html"),
      NodePath.join(__dirname, "prismux-boot-splash.css"),
      NodePath.join(__dirname, "PrismuxBootSplash.tsx"),
    ];
    for (const filePath of files) {
      const content = NodeFS.readFileSync(filePath, "utf8");
      expect(content, `${NodePath.basename(filePath)} missing dexter-st attribution`).toContain(
        "From Uiverse.io by dexter-st - https://uiverse.io/dexter-st/wicked-elephant-4",
      );
      expect(content, `${NodePath.basename(filePath)} missing dexter-st MIT line`).toContain(
        "MIT License, Copyright (c) dexter-st",
      );
      expect(content, `${NodePath.basename(filePath)} missing AqFox attribution`).toContain(
        "From Uiverse.io by AqFox - https://uiverse.io/AqFox/young-dragon-29",
      );
      expect(content, `${NodePath.basename(filePath)} missing AqFox MIT line`).toContain(
        "MIT License, Copyright (c) AqFox (Aquilix)",
      );
    }
  });

  it("removes .pmx-brand-chip, enlarges .pmx-agent, and keeps bottom-right 44px #004dff 3D cube unchanged", () => {
    const css = NodeFS.readFileSync(NodePath.join(__dirname, "prismux-boot-splash.css"), "utf8");
    const html = NodeFS.readFileSync(NodePath.join(WEB_ROOT, "index.html"), "utf8");
    const tsx = NodeFS.readFileSync(NodePath.join(__dirname, "PrismuxBootSplash.tsx"), "utf8");

    expect(css).not.toContain("pmx-brand-chip");
    expect(html).not.toContain("pmx-brand-chip");
    expect(tsx).not.toContain("pmx-brand-chip");
    expect(html).not.toContain("8·Agent");
    expect(tsx).not.toContain("8·Agent");

    for (const stylesheet of [css, html]) {
      expect(stylesheet).toContain("height: clamp(238px, 35.5vh, 415px);");
      expect(stylesheet).toContain("width: clamp(220px, 33vh, 385px);");
      expect(stylesheet).toContain("right: 40px;");
      expect(stylesheet).toContain("bottom: 36px;");
      expect(stylesheet).toContain("--pmx-cube-size: 44px;");
      expect(stylesheet).toContain("border: 2px solid #004dff;");
      expect(stylesheet).toContain("background-color: rgba(0, 77, 255, 0.2);");
      expect(stylesheet).toContain("rotate(45deg) rotateX(-385deg) rotateY(385deg)");
      expect(stylesheet).toContain("@media (prefers-reduced-motion: reduce)");
    }

    expect(css).toContain("-webkit-mask: repeating-linear-gradient");
    expect(css).toContain("mask: repeating-linear-gradient");
  });

  it("keeps V4.2 volumetric prism WebGL2 shader guards and zero-overlap Celestial Crescent coordinates on 1280x800 and 1920x1080", () => {
    expect(PRISMUX_BOOT_FS_SRC).toContain("sdEqTri2D");
    expect(PRISMUX_BOOT_FS_SRC).toContain("if (fwd <= -0.004) continue;");
    expect(PRISMUX_BOOT_AGENTS).toHaveLength(8);
    expect(PRISMUX_BOOT_AGENTS.map((a) => a.id)).toEqual([
      "glm",
      "claude",
      "grok",
      "gpt",
      "deepseek",
      "qwen",
      "gemini",
      "kimi",
    ]);

    for (const [vw, vh] of [
      [1280, 800],
      [1920, 1080],
    ] as const) {
      const asp = vw / vh;
      const baseH = Math.min(415, Math.max(238, 0.355 * vh));
      const baseW = Math.min(385, Math.max(220, 0.33 * vh));
      const dispX = PRISMUX_BOOT_PRISM_X + 0.068 / asp;
      const dispY = PRISMUX_BOOT_PRISM_Y - 0.004;

      const rects = PRISMUX_BOOT_AGENTS.map((agent, i) => {
        const h = baseH * agent.scale;
        const w = Math.min(baseW * agent.scale, h * (agent.width / agent.height));
        const cx = (agent.x / 100) * vw;
        const cy = (agent.y / 100) * vh;
        const facetY = dispY + (i / 7 - 0.5) * 0.072;
        const angle = Math.atan2(agent.y / 100 - facetY, (agent.x / 100 - dispX) * asp);
        return {
          id: agent.id,
          left: cx - w / 2,
          right: cx + w / 2,
          top: cy - h / 2,
          bottom: cy + h / 2,
          angle,
        };
      });

      for (let i = 0; i < rects.length - 1; i++) {
        expect(rects[i + 1]!.angle).toBeGreaterThan(rects[i]!.angle);
      }

      const cubeZoneLeft = vw - 120;
      const cubeZoneTop = vh - 116;
      for (const rect of rects) {
        expect(rect.top).toBeGreaterThanOrEqual(0);
        expect(rect.bottom).toBeLessThanOrEqual(vh);
        expect(rect.right).toBeLessThanOrEqual(vw);
        // Clear of upper-left Prismux brand lockup and bottom-right 44px cube
        expect(rect.left > vw * 0.35 || rect.top > vh * 0.16).toBe(true);
        expect(rect.right < cubeZoneLeft || rect.bottom < cubeZoneTop).toBe(true);
      }

      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i]!;
          const b = rects[j]!;
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          expect(overlapX > 0 && overlapY > 0, `${a.id} overlaps ${b.id} at ${vw}x${vh}`).toBe(
            false,
          );
        }
      }
    }
  });

  it("resolves logo and boot-agent sprite paths for http: and file: protocols", () => {
    vi.stubGlobal("window", { location: { protocol: "https:" } });
    expect(resolvePrismuxLogoSrc()).toBe("/prismux-logo.png");
    expect(resolveBootAgentSrc("deepseek")).toBe("/boot-agents/deepseek.webp");

    vi.stubGlobal("window", { location: { protocol: "file:" } });
    expect(resolvePrismuxLogoSrc()).toBe("./prismux-logo.png");
    expect(resolveBootAgentSrc("deepseek")).toBe("./boot-agents/deepseek.webp");
  });

  it("keeps PrismuxPrismLoader and PrismuxLogoCubeSpinner backward-compatible exports", () => {
    const loaderHtml = renderToStaticMarkup(<PrismuxPrismLoader />);
    expect(loaderHtml).toContain('data-pmx-prism-loader="true"');
    expect(loaderHtml).toContain('data-pmx-loader-beam="true"');
    expect(loaderHtml).not.toContain("<img");
    const letterMatches = [...loaderHtml.matchAll(/data-pmx-loader-letter="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(letterMatches).toEqual([...PRISMUX_BOOT_SPLASH_LETTERS]);
    for (const delay of PRISMUX_BOOT_LETTER_DELAYS_SEC) {
      expect(loaderHtml).toContain(`animation-delay:${delay}s`);
    }

    const cubeHtml = renderToStaticMarkup(<PrismuxLogoCubeSpinner logoSrc="/prismux-logo.png" />);
    expect(cubeHtml).toContain('data-pmx-logo-cube="true"');
    expect(cubeHtml).toContain("--pmx-cube-size:44px");
    const faceMatches = [...cubeHtml.matchAll(/data-pmx-cube-face="(\d+)"/g)].map((m) =>
      Number(m[1]),
    );
    expect(faceMatches).toEqual([...PRISMUX_BOOT_CUBE_FACE_INDICES]);
  });

  it("renders V4.2 PrismuxBootSplashView with useGT() subtitle and untranslated Prismux wordmark", async () => {
    await initializeGT({
      defaultLocale: "en",
      locales: ["en", "zh"],
      loadTranslations: async (locale) =>
        locale === "zh"
          ? {
              "79ccb2115aa3b4b4": "Prismux 正在加载",
              aea4cb3b64c17881: "Prismux 加载立方体",
            }
          : {},
      cacheExpiryTime: null,
    });
    const zhSnap = await getTranslationsSnapshot("zh");

    const enHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{}}>
        <PrismuxBootSplashView mode="cinematic" />
      </GTProvider>,
    );
    expect(enHtml).toContain('data-pmx-boot-splash="true"');
    expect(enHtml).toContain('id="pmx-gl-canvas"');
    expect(enHtml).toContain('id="pmx-fg-canvas"');
    expect(enHtml).toContain('<h1 class="pmx-brand-wordmark">Prismux</h1>');
    expect(enHtml).not.toContain('data-pmx-boot-subtitle="true"');
    expect(enHtml).not.toContain("pmx-brand-sub");
    expect(enHtml).toContain('aria-label="Prismux loading"');
    expect(enHtml).toContain('data-pmx-boot-skip-dock="true"');
    expect(enHtml).toContain('data-pmx-boot-progress-fill="true"');
    expect(enHtml).toContain("Click or press Esc to skip");
    expect(enHtml).toContain('data-pmx-boot-cube-corner="true"');
    expect(enHtml).toContain('data-pmx-logo-cube="true"');
    expect(enHtml).not.toContain("pmx-brand-chip");
    for (const agent of PRISMUX_BOOT_AGENTS) {
      expect(enHtml).toContain(`data-agent-id="${agent.id}"`);
      expect(enHtml).toContain(`/boot-agents/${agent.id}.webp`);
    }

    const zhHtml = renderToStaticMarkup(
      <GTProvider locale="zh" translations={zhSnap}>
        <PrismuxBootSplashView mode="cinematic" />
      </GTProvider>,
    );
    expect(zhHtml).toContain('<h1 class="pmx-brand-wordmark">Prismux</h1>');
    expect(zhHtml).not.toContain('data-pmx-boot-subtitle="true"');
    expect(zhHtml).toContain('aria-label="Prismux 正在加载"');
    expect(zhHtml).toContain("点击或按 Esc 跳过");
    expect(resolveBootSplashSkipHint("zh")).toBe("点击或按 Esc 跳过");
    expect(resolveBootSplashSkipHint("en")).toBe("Click or press Esc to skip");

    // Default PrismuxBootSplashView renders new minimal handwritten signature-smoke splash + 3D cube
    const defaultMinimalHtml = renderToStaticMarkup(
      <GTProvider locale="zh" translations={zhSnap}>
        <PrismuxBootSplashView />
      </GTProvider>,
    );
    expect(defaultMinimalHtml).toContain('data-splash-mode="minimal"');
    expect(defaultMinimalHtml).toContain('data-pmx-sig-svg="true"');
    expect(defaultMinimalHtml).toContain('data-pmx-sig-smoke="true"');
    expect(defaultMinimalHtml).toContain('data-pmx-sig-converge="true"');
    expect(defaultMinimalHtml).toContain('data-pmx-logo-cube="true"');
    expect(defaultMinimalHtml).not.toContain('id="pmx-gl-canvas"');
    expect(defaultMinimalHtml).not.toContain("/boot-agents/");
  });

  it("inlines V4.2 #pmx-boot-splash in index.html with all 10 locale fallbacks, file:// rewrite, and cold-start Chinese detection", () => {
    const html = NodeFS.readFileSync(NodePath.join(WEB_ROOT, "index.html"), "utf8");
    expect(html).toContain(`id="${PRISMUX_BOOT_SPLASH_ID}"`);
    expect(html).toContain('id="pmx-gl-canvas"');
    expect(html).toContain('id="pmx-fg-canvas"');
    expect(html).toContain('<h1 class="pmx-brand-wordmark">Prismux</h1>');
    expect(html).not.toContain('data-pmx-boot-subtitle="true"');
    expect(html).toContain("pmx-boot-cube-corner");
    expect(html).not.toContain("data:image/webp;base64");
    for (const agent of PRISMUX_BOOT_AGENTS) {
      expect(html).toContain(`/boot-agents/${agent.id}.webp`);
    }
    expect((html.match(/data-pmx-cube-face="/g) ?? []).length).toBe(6);

    for (const locale of SUPPORTED_LOCALES) {
      const escaped = locale.replace("-", "\\-");
      expect(html).toMatch(new RegExp(`["']?${escaped}["']?\\s*:`));
    }

    // Extract the inline boot splash script (last inline <script> before module bootstrap)
    const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    const bootScript = inlineScripts.at(-1)!;
    expect(bootScript).toContain("prismux:boot-locale");
    expect(bootScript).toContain("prismux:client-settings:v1");
    expect(bootScript).toContain("Prismux 正在加载");

    const runBootScript = (opts: {
      bootLocale?: string;
      clientSettings?: Record<string, unknown>;
      desktopLocale?: string;
      navigatorLanguages?: string[];
      timeZone?: string;
      protocol?: string;
    }) => {
      const env = createMockDomEnvironment({
        protocol: opts.protocol ?? "http:",
        webgl2Supported: false,
      });
      const splash = new env.MockElement();
      splash.id = PRISMUX_BOOT_SPLASH_ID;
      env.body.appendChild(splash);
      if (opts.bootLocale) {
        env.storageMap.set("prismux:boot-locale", opts.bootLocale);
      }
      if (opts.clientSettings) {
        env.storageMap.set("prismux:client-settings:v1", JSON.stringify(opts.clientSettings));
      }
      if (opts.desktopLocale !== undefined) {
        const desktopLocale = opts.desktopLocale;
        env.win.desktopBridge = { getSystemLocale: () => desktopLocale };
      }
      const origDateTimeFormat = Intl.DateTimeFormat;
      const sandbox = {
        window: env.win,
        document: env.doc,
        navigator: {
          languages: opts.navigatorLanguages ?? ["en-US"],
          language: opts.navigatorLanguages?.[0] ?? "en-US",
        },
        Intl: {
          DateTimeFormat: () => ({
            resolvedOptions: () => ({ timeZone: opts.timeZone ?? "UTC" }),
          }),
        },
        performance: { now: () => 50 },
        requestAnimationFrame: env.win.requestAnimationFrame,
        cancelAnimationFrame: env.win.cancelAnimationFrame,
        HTMLImageElement: env.MockElement,
        Element: env.MockElement,
        MutationObserver: undefined,
        Float32Array,
        Math,
      };
      void origDateTimeFormat;
      NodeVM.runInNewContext(bootScript, sandbox);
      return env;
    };

    // 1. Persisted prismux:boot-locale takes priority
    const env1 = runBootScript({ bootLocale: "zh", navigatorLanguages: ["en-US"] });
    expect(env1.nodesById.get(PRISMUX_BOOT_SPLASH_ID)?.getAttribute("aria-label")).toBe(
      "Prismux 正在加载",
    );
    env1.win.__pmxBootSplashDispose?.();

    // 2. Fallback to prismux:client-settings:v1.language
    const env2 = runBootScript({
      clientSettings: { language: "zh" },
      navigatorLanguages: ["en-US"],
    });
    expect(env2.nodesById.get(PRISMUX_BOOT_SPLASH_ID)?.getAttribute("aria-label")).toBe(
      "Prismux 正在加载",
    );
    env2.win.__pmxBootSplashDispose?.();

    // 3. Fallback when "system" -> timezone / desktopBridge / navigator.languages
    const env3 = runBootScript({
      clientSettings: { language: "system" },
      navigatorLanguages: ["en-US"],
      timeZone: "Asia/Shanghai",
    });
    expect(env3.nodesById.get(PRISMUX_BOOT_SPLASH_ID)?.getAttribute("aria-label")).toBe(
      "Prismux 正在加载",
    );
    env3.win.__pmxBootSplashDispose?.();

    const env4 = runBootScript({
      navigatorLanguages: ["en-US"],
      desktopLocale: "ja-JP",
      timeZone: "America/New_York",
      protocol: "file:",
    });
    expect(env4.nodesById.get(PRISMUX_BOOT_SPLASH_ID)?.getAttribute("aria-label")).toBe(
      "Prismux を読み込み中",
    );
    expect(env4.imgEls[0]?.getAttribute("src")).toBe("./prismux-logo.png");
    // 默认走新极简签名模式，不会改写/下载 AI 娘 WebP，开启 enableCinematicBootSplash 时才改写
    env4.win.__pmxBootSplashDispose?.();

    const env4Cinematic = createMockDomEnvironment({
      protocol: "file:",
      webgl2Supported: false,
    });
    const cinSplash = new env4Cinematic.MockElement();
    cinSplash.id = PRISMUX_BOOT_SPLASH_ID;
    env4Cinematic.body.appendChild(cinSplash);
    env4Cinematic.storageMap.set(
      "prismux.appearance.v1",
      JSON.stringify({ enableCinematicBootSplash: true }),
    );
    NodeVM.runInNewContext(bootScript, {
      window: env4Cinematic.win,
      document: env4Cinematic.doc,
      navigator: { languages: ["en-US"], language: "en-US" },
      Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: "UTC" }) }) },
      performance: { now: () => 50 },
      requestAnimationFrame: env4Cinematic.win.requestAnimationFrame,
      cancelAnimationFrame: env4Cinematic.win.cancelAnimationFrame,
      HTMLImageElement: env4Cinematic.MockElement,
      Element: env4Cinematic.MockElement,
      MutationObserver: undefined,
      Float32Array,
      Uint8Array,
      Math,
    });
    expect(env4Cinematic.imgEls[1]?.getAttribute("src")).toBe("./boot-agents/glm.webp");
    env4Cinematic.win.__pmxBootSplashDispose?.();
  });

  it("enforces 5000ms 4-act choreography, 600ms soft fade-out (4.4s->5.0s), Canvas 2D fallback, and zero-leak cleanup on dismissal", async () => {
    vi.useFakeTimers();
    const env = createMockDomEnvironment({ webgl2Supported: false });
    let now = 100;
    vi.stubGlobal("document", env.doc);
    vi.stubGlobal("window", env.win);
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal("HTMLImageElement", env.MockElement);
    vi.stubGlobal("Element", env.MockElement);

    expect(PRISMUX_BOOT_SPLASH_MIN_DURATION_MS).toBe(5000);
    expect(PRISMUX_BOOT_SPLASH_DEFAULT_PREVIEW_MS).toBe(5000);
    expect(PRISMUX_BOOT_SPLASH_FADE_MS).toBe(600);
    expect(PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS).toBe(180);

    // Seed cold-start cinematic splash and test dispose hook cleanup
    const coldDisposeSpy = vi.fn();
    env.win.__pmxBootSplashDispose = coldDisposeSpy;
    env.win.__pmxBootSplashStartedAt = 0;
    env.win.__pmxCinematicBootSplash = true;
    const initialSplash = new env.MockElement();
    initialSplash.id = PRISMUX_BOOT_SPLASH_ID;
    initialSplash.dataset.splashMode = "cinematic";
    env.body.appendChild(initialSplash);

    installPrismuxBootSplashLifecycle();
    expect(typeof env.win.__prismuxShowBootSplash).toBe("function");
    // Flush the lifecycle's initial rAF callback so dismissPrismuxBootSplash schedules its timer.
    vi.advanceTimersByTime(16);

    // Total 5000ms with 600ms fade -> fade begins at 4400ms (started at 0, scheduled at 100 -> 4300ms remaining)
    const fadeStartMs = PRISMUX_BOOT_SPLASH_MIN_DURATION_MS - PRISMUX_BOOT_SPLASH_FADE_MS;
    vi.advanceTimersByTime(fadeStartMs - 150);
    expect(initialSplash.classList.contains("pmx-boot-splash-leaving")).toBe(false);
    expect(env.nodesById.has(PRISMUX_BOOT_SPLASH_ID)).toBe(true);

    // Leaving starts at 4400ms
    vi.advanceTimersByTime(150);
    expect(initialSplash.classList.contains("pmx-boot-splash-leaving")).toBe(true);
    expect(initialSplash.dataset.pmxBootSplashState).toBe("leaving");

    // Removed after 600ms fade (5000ms total) and cold-start disposer called
    vi.advanceTimersByTime(PRISMUX_BOOT_SPLASH_FADE_MS);
    expect(env.nodesById.has(PRISMUX_BOOT_SPLASH_ID)).toBe(false);
    expect(initialSplash.removed).toBe(true);
    expect(coldDisposeSpy).toHaveBeenCalledTimes(1);
    expect(env.windowListeners.get("keydown")?.size ?? 0).toBe(0);

    // Now test preview mount with Canvas 2D fallback (webgl2Supported=false)
    now = 6000;
    const dispose = showPrismuxBootSplashPreview(1200, "cinematic");
    const previewNode = env.doc.getElementById(PRISMUX_BOOT_SPLASH_ID);
    expect(previewNode).not.toBeNull();
    expect(previewNode?.dataset.pmxBootPreview).toBe("true");
    expect(previewNode?.innerHTML).not.toContain('data-pmx-boot-subtitle="true"');
    expect(previewNode?.innerHTML).toContain('data-pmx-boot-skip-dock="true"');
    expect(previewNode?.innerHTML).toContain('data-pmx-cube-face="6"');
    expect(previewNode?.innerHTML).not.toContain("pmx-brand-chip");
    // Advance two rAF ticks so the stage paints Canvas 2D fallback frames
    vi.advanceTimersByTime(32);
    expect(env.canvas2dSpy.fillRect).toHaveBeenCalled();
    expect(env.windowListeners.get("resize")?.size).toBe(1);
    expect(env.windowListeners.get("pointermove")?.size).toBe(1);
    expect(env.windowListeners.get("keydown")?.size).toBe(1);

    // 1200ms total - 600ms fade = 600ms hold -> 568ms left after 32ms
    vi.advanceTimersByTime(568);
    expect(previewNode?.classList.contains("pmx-boot-splash-leaving")).toBe(true);
    vi.advanceTimersByTime(PRISMUX_BOOT_SPLASH_FADE_MS);
    expect(env.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)).toBeNull();
    expect(env.windowListeners.get("resize")?.size ?? 0).toBe(0);
    expect(env.windowListeners.get("pointermove")?.size ?? 0).toBe(0);
    expect(env.windowListeners.get("keydown")?.size ?? 0).toBe(0);
    expect(env.activeRafIds.size).toBe(0);

    // Also verify WebGL2 context/program/VAO cleanup on immediate dismiss
    vi.unstubAllGlobals();
    vi.useFakeTimers();
    const glEnv = createMockDomEnvironment({ webgl2Supported: true });
    vi.stubGlobal("document", glEnv.doc);
    vi.stubGlobal("window", glEnv.win);
    vi.stubGlobal("performance", { now: () => 8000 });
    vi.stubGlobal("HTMLImageElement", glEnv.MockElement);
    vi.stubGlobal("Element", glEnv.MockElement);

    const holdDispose = showPrismuxBootSplashPreview(0, "cinematic");
    expect(glEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)).not.toBeNull();
    vi.advanceTimersByTime(32);
    expect(glEnv.webglSpy.drawArrays).toHaveBeenCalled();
    holdDispose();
    await dismissPrismuxBootSplash({ immediate: true });
    expect(glEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)).toBeNull();
    expect(glEnv.webglSpy.deleteProgram).toHaveBeenCalled();
    expect(glEnv.webglSpy.deleteVertexArray).toHaveBeenCalled();
    expect(glEnv.webglSpy.loseContext).toHaveBeenCalled();
    expect(glEnv.windowListeners.get("resize")?.size ?? 0).toBe(0);
    expect(glEnv.windowListeners.get("pointermove")?.size ?? 0).toBe(0);
    expect(glEnv.windowListeners.get("keydown")?.size ?? 0).toBe(0);
    expect(glEnv.activeRafIds.size).toBe(0);
    void dispose;
  });

  it("defaults to new handwritten signature-smoke-converge minimal splash (0 AI-girl WebGL2/WebP), keeps AI-girl opt-in via enableCinematicBootSplash, supports light/dark & top-left convergence, and preserves click/Esc skip", async () => {
    const html = NodeFS.readFileSync(NodePath.join(WEB_ROOT, "index.html"), "utf8");
    const inlineScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    const bootScript = inlineScripts.at(-1)!;

    // 1. Static HTML includes signature-smoke stage and defers 8 agent WebPs to data-src
    expect(html).toContain('data-pmx-sig-svg="true"');
    expect(html).toContain('data-pmx-sig-smoke="true"');
    expect(html).toContain('data-pmx-sig-converge="true"');
    expect(html).toContain('data-src="/boot-agents/glm.webp"');
    expect(html).not.toMatch(/\ssrc="\/boot-agents\//);

    // 2. Signature geometry & light/dark palette verification
    const sigGeom = getPrismuxSignatureGeometry();
    expect(sigGeom.w).toBe(1520);
    expect(sigGeom.h).toBe(560);
    expect(sigGeom.frames.length).toBeGreaterThanOrEqual(90);
    expect(PRISMUX_SIGNATURE_LETTERS).toEqual(["P", "r", "i", "s", "m", "u", "x"]);

    const paletteEnv = createMockDomEnvironment();
    const darkPalette = resolveSignatureIntroPalette(paletteEnv.doc as unknown as Document);
    expect(darkPalette.isDark).toBe(true);
    expect(darkPalette.inkHex).toBe("#f2f5fc");
    paletteEnv.doc.documentElement.classList.remove("dark");
    const lightPalette = resolveSignatureIntroPalette(paletteEnv.doc as unknown as Document);
    expect(lightPalette.isDark).toBe(false);
    expect(lightPalette.inkHex).toBe("#171614");

    const fallbackTarget = measureTopLeftBrandTarget(paletteEnv.doc as unknown as Document);
    expect(fallbackTarget.found).toBe(false);
    expect(fallbackTarget.glyphRects).toHaveLength(7);

    // 3. Inline index.html boot script defaults to minimal signature splash with 0 WebGL2 prism / 0 agent WebP decode
    const minEnv = createMockDomEnvironment({ webgl2Supported: true });
    for (let i = 0; i < PRISMUX_BOOT_AGENTS.length; i++) {
      const img = minEnv.agentImgs[i]!;
      img.attributes.delete("src");
      img.setAttribute("data-src", `/boot-agents/${PRISMUX_BOOT_AGENTS[i]!.id}.webp`);
    }
    const splashEl = new minEnv.MockElement();
    splashEl.id = PRISMUX_BOOT_SPLASH_ID;
    minEnv.body.appendChild(splashEl);
    // 即使旧配置留有 skipBootSplash: false，只要未显式开启 enableCinematicBootSplash，仍默认走新极简签名开屏
    minEnv.storageMap.set("prismux.appearance.v1", JSON.stringify({ skipBootSplash: false }));
    const rafSpy = vi.fn(() => 1);
    NodeVM.runInNewContext(bootScript, {
      window: minEnv.win,
      document: minEnv.doc,
      navigator: { languages: ["zh-CN"], language: "zh-CN" },
      Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: "Asia/Shanghai" }) }) },
      performance: { now: () => 0 },
      requestAnimationFrame: rafSpy,
      cancelAnimationFrame: vi.fn(),
      HTMLImageElement: minEnv.MockElement,
      Element: minEnv.MockElement,
      MutationObserver: undefined,
      Float32Array,
      Uint8Array,
      Math,
    });
    expect(splashEl.removed).toBe(false);
    expect(minEnv.nodesById.has(PRISMUX_BOOT_SPLASH_ID)).toBe(true);
    expect(splashEl.dataset.splashMode).toBe("minimal");
    expect(minEnv.doc.documentElement.dataset.pmxSplashMode).toBe("minimal");
    expect(minEnv.doc.documentElement.dataset.pmxBootBrandPending).toBe("1");
    expect(splashEl.getAttribute("aria-label")).toBe("Prismux 正在加载");
    expect(minEnv.glCanvas.removed).toBe(true);
    expect(minEnv.fgCanvas.removed).toBe(true);
    expect(minEnv.agentsStageEl.removed).toBe(true);
    expect(minEnv.brandLockup.removed).toBe(true);
    expect(minEnv.skipDockEl.removed).toBe(true);
    expect(minEnv.sigSvgEl.children.length).toBeGreaterThanOrEqual(90);
    expect(minEnv.agentImgs[0]?.getAttribute("src")).toBeNull();
    expect(minEnv.webglSpy.getContextCalls).not.toHaveBeenCalled();
    expect(typeof minEnv.win.__pmxSigBootStopColdWriter).toBe("function");
    minEnv.win.__pmxBootSplashDispose?.();

    // 4. Runtime preferences & full signature-smoke-converge handoff lifecycle
    vi.useFakeTimers();
    const rtEnv = createMockDomEnvironment({ webgl2Supported: false });
    const coldSplash = new rtEnv.MockElement();
    coldSplash.id = PRISMUX_BOOT_SPLASH_ID;
    coldSplash.dataset.splashMode = "minimal";
    rtEnv.body.appendChild(coldSplash);
    rtEnv.win.__pmxBootSplashStartedAt = 0;
    rtEnv.win.__pmxSigBootStartedAt = 0;
    let fakeNow = 0;
    vi.stubGlobal("document", rtEnv.doc);
    vi.stubGlobal("window", rtEnv.win);
    vi.stubGlobal("performance", { now: () => fakeNow });
    vi.stubGlobal("HTMLImageElement", rtEnv.MockElement);
    vi.stubGlobal("Element", rtEnv.MockElement);
    vi.stubGlobal("requestAnimationFrame", rtEnv.win.requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", rtEnv.win.cancelAnimationFrame);

    expect(readCinematicBootSplashPreference()).toBe(false);
    expect(readSkipBootSplashPreference()).toBe(true);

    const minimalDismissPromise = dismissPrismuxBootSplash();
    // 汇聚前左上角真实品牌区保持待聚隐藏
    expect(rtEnv.doc.documentElement.dataset.pmxBootBrandPending).toBe("1");
    // 推进完整签名+烟雾+汇聚+交接时间轴
    for (let step = 0; step < 260; step++) {
      fakeNow += 16;
      vi.advanceTimersByTime(16);
    }
    vi.advanceTimersByTime(250);
    await minimalDismissPromise;
    expect(coldSplash.removed).toBe(true);
    expect(rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)).toBeNull();
    // 交接完成后必须清除待聚隐藏锁
    expect(rtEnv.doc.documentElement.dataset.pmxBootBrandPending).toBeUndefined();

    // 5. Dual-mode preview: default previews minimal signature splash; explicit "cinematic" previews 5s AI-girl stage
    const stopMinPreview = showPrismuxBootSplashPreview(undefined, "minimal");
    const minPreviewEl = rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID);
    expect(minPreviewEl).not.toBeNull();
    expect(minPreviewEl?.dataset.splashMode).toBe("minimal");
    expect(minPreviewEl?.innerHTML).toContain('data-pmx-sig-svg="true"');
    expect(minPreviewEl?.innerHTML).toContain('data-pmx-logo-cube="true"');
    stopMinPreview();
    await dismissPrismuxBootSplash({ immediate: true });
    expect(rtEnv.doc.documentElement.dataset.pmxBootBrandPending).toBeUndefined();

    const stopCinPreview = showPrismuxBootSplashPreview(5000, "cinematic");
    const cinPreviewEl = rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID);
    expect(cinPreviewEl).not.toBeNull();
    expect(cinPreviewEl?.dataset.pmxBootPreview).toBe("true");
    expect(cinPreviewEl?.dataset.splashMode).toBe("cinematic");
    expect(cinPreviewEl?.innerHTML).toContain('id="pmx-gl-canvas"');
    expect(cinPreviewEl?.innerHTML).toContain("/boot-agents/deepseek.webp");
    expect(rtEnv.doc.documentElement.dataset.pmxBootSplashActive).toBe("1");
    stopCinPreview();
    await dismissPrismuxBootSplash({ immediate: true });
    expect(rtEnv.doc.documentElement.dataset.pmxBootSplashActive).toBeUndefined();

    // 6. Temporary click and Escape skip fast-dismiss without mutating localStorage and unfreeze #root before fade
    const persistedBefore = JSON.stringify({
      enableCinematicBootSplash: true,
      skipBootSplash: false,
      themeMode: "dark",
    });
    rtEnv.storageMap.set("prismux.appearance.v1", persistedBefore);
    rtEnv.doc.documentElement.dataset.pmxCinematicBootSplash = "1";
    rtEnv.win.__pmxCinematicBootSplash = true;
    expect(readCinematicBootSplashPreference()).toBe(true);

    const previewClick = showPrismuxBootSplashPreview(5000, "cinematic");
    const clickTarget = rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)!;
    expect(clickTarget).not.toBeNull();
    expect(rtEnv.doc.documentElement.dataset.pmxBootSplashActive).toBe("1");
    for (const handler of clickTarget.listeners.get("click") ?? []) {
      (handler as () => void)();
    }
    expect(rtEnv.doc.documentElement.dataset.pmxBootSplashActive).toBeUndefined();
    expect(clickTarget.classList.contains("pmx-boot-splash-skipping")).toBe(true);
    expect(clickTarget.classList.contains("pmx-boot-splash-leaving")).toBe(true);
    vi.advanceTimersByTime(PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS);
    expect(rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)).toBeNull();
    expect(rtEnv.storageMap.get("prismux.appearance.v1")).toBe(persistedBefore);
    void previewClick;

    const previewEsc = showPrismuxBootSplashPreview(5000, "cinematic");
    const escTarget = rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)!;
    for (const handler of rtEnv.windowListeners.get("keydown") ?? []) {
      (handler as (ev: { key: string }) => void)({ key: "Escape" });
    }
    expect(rtEnv.doc.documentElement.dataset.pmxBootSplashActive).toBeUndefined();
    expect(escTarget.classList.contains("pmx-boot-splash-skipping")).toBe(true);
    vi.advanceTimersByTime(PRISMUX_BOOT_SPLASH_MANUAL_SKIP_FADE_MS);
    expect(rtEnv.doc.getElementById(PRISMUX_BOOT_SPLASH_ID)).toBeNull();
    expect(rtEnv.storageMap.get("prismux.appearance.v1")).toBe(persistedBefore);
    expect(rtEnv.windowListeners.get("keydown")?.size ?? 0).toBe(0);
    void previewEsc;

    // 7. prefers-reduced-motion: reduce fast-tracks dismissal cleanly in default minimal mode
    const rmEnv = createMockDomEnvironment({ webgl2Supported: false, reducedMotion: true });
    const rmSplash = new rmEnv.MockElement();
    rmSplash.id = PRISMUX_BOOT_SPLASH_ID;
    rmSplash.dataset.splashMode = "minimal";
    rmEnv.body.appendChild(rmSplash);
    rmEnv.win.__pmxBootSplashStartedAt = 0;
    vi.stubGlobal("document", rmEnv.doc);
    vi.stubGlobal("window", rmEnv.win);
    vi.stubGlobal("performance", { now: () => 0 });
    vi.stubGlobal("requestAnimationFrame", rmEnv.win.requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", rmEnv.win.cancelAnimationFrame);

    const rmDone = dismissPrismuxBootSplash();
    vi.advanceTimersByTime(200);
    expect(rmSplash.classList.contains("pmx-boot-splash-leaving")).toBe(true);
    vi.advanceTimersByTime(160);
    await rmDone;
    expect(rmSplash.removed).toBe(true);
    expect(rmEnv.doc.documentElement.dataset.pmxBootBrandPending).toBeUndefined();
  });

  it("pre-decodes sprites, warms up 1 WebGL2 frame, starts .pmx-splash-playing via double rAF (with 350ms ceiling), caps DPR <= 1.5, clamps dt <= 32ms, and enforces compositor-only CSS", async () => {
    // 1. Static CSS & HTML GPU compositor purity guards
    const css = NodeFS.readFileSync(NodePath.join(__dirname, "prismux-boot-splash.css"), "utf8");
    const html = NodeFS.readFileSync(NodePath.join(WEB_ROOT, "index.html"), "utf8");
    const styleMatch = html.match(/<style id="pmx-boot-splash-style">([\s\S]*?)<\/style>/);
    expect(styleMatch?.[1]).toBeTruthy();
    const inlineCss = styleMatch![1]!;

    for (const [label, rawSheet] of [
      ["prismux-boot-splash.css", css],
      ["index.html inline style", inlineCss],
    ] as const) {
      const sheet = rawSheet.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(sheet, `${label} must freeze #root while boot splash active`).toContain(
        'html[data-pmx-boot-splash-active="1"]',
      );
      expect(sheet, `${label} must trigger animations on .pmx-splash-playing`).toContain(
        ".pmx-splash-playing",
      );
      expect(sheet, `${label} must contain layout/style/paint`).toContain(
        "contain: layout style paint;",
      );
      expect(sheet, `${label} must remove filter: blur from boot animations`).not.toContain(
        "filter: blur(",
      );
      expect(sheet, `${label} must remove filter: drop-shadow from boot stage`).not.toContain(
        "filter: drop-shadow(",
      );
      expect(sheet, `${label} must remove brightness() blur() animations`).not.toContain(
        "brightness(",
      );
      expect(sheet, `${label} must remove CPU background-position keyframe repaint`).not.toContain(
        "background-position:",
      );
      expect(sheet, `${label} must not blur WebGL2 behind brand badge or pills`).not.toMatch(
        /\.pmx-(?:brand-badge|agent-pill)\s*\{[^}]*backdrop-filter:/,
      );
    }

    // 2. Async img.decode() warm-up barrier + 1-frame WebGL2 warm-up + double rAF + DPR cap + dt clamp
    vi.useFakeTimers();
    const env = createMockDomEnvironment({ webgl2Supported: true });
    env.win.devicePixelRatio = 2; // 4K 200% display -> must clamp <= 1.5
    let now = 500;
    const queuedRafs: Array<{ id: number; cb: (t: number) => void }> = [];
    let nextRafId = 1;
    env.win.requestAnimationFrame = (cb: (t: number) => void) => {
      const id = nextRafId++;
      queuedRafs.push({ id, cb });
      return id;
    };
    env.win.cancelAnimationFrame = (id: number) => {
      const idx = queuedRafs.findIndex((item) => item.id === id);
      if (idx >= 0) queuedRafs.splice(idx, 1);
    };

    const resolvers: Array<() => void> = [];
    for (const img of env.imgEls) {
      (img as unknown as { decoding?: string; decode?: () => Promise<void> }).decoding = "auto";
      (img as unknown as { decode?: () => Promise<void> }).decode = () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
    }

    const root = new env.MockElement();
    root.id = PRISMUX_BOOT_SPLASH_ID;
    env.body.appendChild(root);
    vi.stubGlobal("document", env.doc);
    vi.stubGlobal("window", env.win);
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal("HTMLImageElement", env.MockElement);
    vi.stubGlobal("Element", env.MockElement);

    const dispose = mountPrismuxBootStage(root as unknown as HTMLElement);

    // Warm-up: 1 WebGL2 drawArrays executed immediately, static palette uploaded once, DPR <= 1.5, #root frozen
    expect(env.doc.documentElement.dataset.pmxBootSplashActive).toBe("1");
    expect(env.webglSpy.drawArrays).toHaveBeenCalledTimes(1);
    expect(env.webglSpy.uniform3fv).toHaveBeenCalledTimes(2); // u_colors & u_lcolors once at init
    expect(env.glCanvas.width).toBeLessThanOrEqual(
      Math.round(env.win.innerWidth * PRISMUX_BOOT_SPLASH_MAX_DPR),
    );
    expect(env.fgCanvas.width).toBeLessThanOrEqual(
      Math.round(env.win.innerWidth * PRISMUX_BOOT_SPLASH_MAX_DPR),
    );
    // Playback has NOT started while img.decode() is still pending
    expect(root.classList.contains("pmx-splash-playing")).toBe(false);
    expect(queuedRafs.length).toBe(0);

    // Resolve all image decode promises -> triggers double rAF barrier
    now = 620;
    for (const resolve of resolvers) resolve();
    await vi.advanceTimersByTimeAsync(0);

    // First rAF: commits textures/layers, still not playing until second rAF
    expect(queuedRafs.length).toBe(1);
    expect(root.classList.contains("pmx-splash-playing")).toBe(false);
    const raf1 = queuedRafs.shift()!;
    now = 636;
    raf1.cb(now);
    expect(root.classList.contains("pmx-splash-playing")).toBe(false);

    // Second rAF: anchors __pmxBootSplashStartedAt and starts .pmx-splash-playing at t=0
    expect(queuedRafs.length).toBe(1);
    const raf2 = queuedRafs.shift()!;
    now = 652;
    raf2.cb(now);
    expect(root.classList.contains("pmx-splash-playing")).toBe(true);
    expect(root.dataset.pmxSplashPlaying).toBe("1");
    expect(env.win.__pmxBootSplashStartedAt).toBe(652);

    // Simulate a 250ms OS thread stall -> dt MUST be clamped to <= 32ms (0.032s)
    env.webglSpy.uniform1f.mockClear();
    const tickFrame = queuedRafs.shift()!;
    now = 652 + 250;
    tickFrame.cb(now);
    const elapsedCall = env.webglSpy.uniform1f.mock.calls.find((call) => call[0] === "u_elapsed");
    expect(elapsedCall).toBeDefined();
    expect(elapsedCall![1] as number).toBeCloseTo(PRISMUX_BOOT_SPLASH_MAX_DT_MS / 1000, 5);
    // Stationary pointer: zero redundant DOM style mutations during tick
    expect(env.brandLockup.style.setProperty).not.toHaveBeenCalled();
    // Static u_colors / u_lcolors NOT re-uploaded per frame
    expect(env.webglSpy.uniform3fv).toHaveBeenCalledTimes(2);

    dispose();
    expect(env.doc.documentElement.dataset.pmxBootSplashActive).toBeUndefined();
    expect(env.webglSpy.loseContext).toHaveBeenCalledTimes(1);

    // 3. Stalled decode() MUST hit the 350ms fallback cap and still start playback
    const stallEnv = createMockDomEnvironment({ webgl2Supported: false });
    for (const img of stallEnv.imgEls) {
      (img as unknown as { decode?: () => Promise<void> }).decode = () =>
        new Promise<void>(() => {});
    }
    const stallRoot = new stallEnv.MockElement();
    stallRoot.id = PRISMUX_BOOT_SPLASH_ID;
    stallEnv.body.appendChild(stallRoot);
    vi.stubGlobal("document", stallEnv.doc);
    vi.stubGlobal("window", stallEnv.win);
    vi.stubGlobal("performance", { now: () => 1000 });

    const stallDispose = mountPrismuxBootStage(stallRoot as unknown as HTMLElement);
    vi.advanceTimersByTime(PRISMUX_BOOT_SPLASH_WARMUP_MAX_MS - 20);
    expect(stallRoot.classList.contains("pmx-splash-playing")).toBe(false);
    // Crossing 350ms + 2 rAF frames (32ms) activates .pmx-splash-playing cleanly
    vi.advanceTimersByTime(20 + 32);
    expect(stallRoot.classList.contains("pmx-splash-playing")).toBe(true);
    stallDispose();
  });

  it("persists prismux:boot-locale and updates active #pmx-boot-splash aria-label when runtime activates a locale", async () => {
    const env = createMockDomEnvironment();
    env.win.localStorage = env.localStorageMock;
    env.storageMap.set("prismux:client-settings:v1", JSON.stringify({ language: "zh" }));
    const splash = new env.MockElement();
    splash.id = PRISMUX_BOOT_SPLASH_ID;
    env.body.appendChild(splash);
    vi.stubGlobal("document", env.doc);
    vi.stubGlobal("window", env.win);

    vi.resetModules();
    vi.doMock("../i18n/initializeI18n", () => ({
      initializeI18n: () => {},
    }));
    vi.doMock("gt-react", async (importOriginal) => {
      const actual = await importOriginal<typeof import("gt-react")>();
      return {
        ...actual,
        getTranslationsSnapshot: async (locale: string) =>
          locale === "zh"
            ? {
                zh: {
                  "Prismux loading": "Prismux 正在加载",
                },
              }
            : {},
      };
    });
    vi.doMock("../hooks/useSettings", () => ({
      getClientSettings: () => ({ language: "zh" }),
      subscribeClientSettings: () => () => {},
      updateClientSettings: async () => {},
    }));

    const { startI18n, whenLocaleReady } = await import("../i18n/runtime");
    const { getReactI18nCache } = await import("gt-react");
    await initializeGT({
      defaultLocale: "en",
      locales: [...SUPPORTED_LOCALES],
      loadTranslations: async (locale) =>
        locale === "zh"
          ? {
              "Prismux loading": "Prismux 正在加载",
            }
          : {},
      cacheExpiryTime: null,
    });
    const cache = getReactI18nCache();
    const origLookup = cache.lookupTranslation.bind(cache);
    vi.spyOn(cache, "lookupTranslation").mockImplementation((locale, source, opts) =>
      locale === "zh" && source === "Prismux loading"
        ? ("Prismux 正在加载" as typeof source)
        : origLookup(locale, source, opts),
    );

    startI18n();
    await whenLocaleReady();

    expect(env.storageMap.get("prismux:boot-locale")).toBe("zh");
    expect(splash.getAttribute("aria-label")).toBe("Prismux 正在加载");
  });

  it("keeps minimal signature-smoke splash GPU-light: zero WebGL cold shader compile, capped 2D mist pyramid, frozen shell backdrop, zero per-frame glyph CSS blur, and zero feTurbulence overlay", () => {
    const introSrc = NodeFS.readFileSync(
      NodePath.join(WEB_ROOT, "src/prismux/prismuxSignatureIntro.ts"),
      "utf8",
    );
    const cssSrc = NodeFS.readFileSync(
      NodePath.join(WEB_ROOT, "src/prismux/prismux-boot-splash.css"),
      "utf8",
    );
    const htmlSrc = NodeFS.readFileSync(NodePath.join(WEB_ROOT, "index.html"), "utf8");

    expect(introSrc).toContain("SMOKE_MAX_RENDER_WIDTH = 640");
    expect(introSrc).toContain("SMOKE_TEX_WIDTH = 512");
    expect(introSrc).toContain("buildPyramidFromBase");
    expect(introSrc).toContain("blur(");
    expect(introSrc).not.toContain("[24, 12]");
    expect(introSrc).toContain("prewarmSmokeTexture");
    expect(introSrc).toContain("__pmxSigGeoCache");
    expect(introSrc).not.toContain('getContext("webgl"');
    expect(introSrc).not.toContain("g.el.style.filter");
    expect(cssSrc).toContain('[data-pmx-shell-backdrop="1"]');
    expect(cssSrc).not.toContain("feTurbulence");
    expect(htmlSrc).toContain('[data-pmx-shell-backdrop="1"]');
    expect(htmlSrc).not.toContain("will-change: transform, opacity, filter");
    expect(htmlSrc).not.toContain("feTurbulence");
  });

  it("moves Part 1 handwriting off main thread via CSS @keyframes pmx-sig-ink, gates Part 2 behind a clean-rAF settle barrier, re-measures unfound brand targets, uses WAAPI for glyph flight, and defers runtime hydration to prismux:boot-splash-complete", async () => {
    const htmlSrc = NodeFS.readFileSync(NodePath.join(WEB_ROOT, "index.html"), "utf8");
    const runtimeSrc = NodeFS.readFileSync(
      NodePath.join(WEB_ROOT, "src/prismux/PrismuxRuntimeProvider.tsx"),
      "utf8",
    );
    const inlineScripts = [...htmlSrc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    const bootScript = inlineScripts.at(-1)!;

    // 1. Part 1 pure CSS compositor keyframes (zero tickCold rAF loop)
    expect(htmlSrc).toContain("@keyframes pmx-sig-ink");
    expect(bootScript).not.toContain("tickCold");

    const minEnv = createMockDomEnvironment({ webgl2Supported: false, reducedMotion: false });
    const splashEl = new minEnv.MockElement();
    splashEl.id = PRISMUX_BOOT_SPLASH_ID;
    minEnv.body.appendChild(splashEl);
    const coldRafQueue: Array<() => void> = [];
    let coldNow = 123;
    const coldRafSpy = vi.fn((cb: () => void) => {
      coldRafQueue.push(cb);
      return coldRafQueue.length;
    });
    NodeVM.runInNewContext(bootScript, {
      window: minEnv.win,
      document: minEnv.doc,
      navigator: { languages: ["zh-CN"], language: "zh-CN" },
      Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: "Asia/Shanghai" }) }) },
      performance: { now: () => coldNow },
      requestAnimationFrame: coldRafSpy,
      cancelAnimationFrame: vi.fn(),
      HTMLImageElement: minEnv.MockElement,
      Element: minEnv.MockElement,
      MutationObserver: undefined,
      Float32Array,
      Uint8Array,
      Math,
    });
    // Cold start keeps CSS ink paused until 2 visible painted frames so the first half of "Prismux" never burns off while hidden
    expect(coldRafSpy).toHaveBeenCalledTimes(1);
    expect(minEnv.sigSvgEl.dataset.pmxSigInkState).toBe("paused");
    expect(minEnv.win.__pmxSigBootStartedAt).toBeUndefined();
    expect(
      (minEnv.win as unknown as { __pmxSigGeoCache?: { frames: unknown[] } }).__pmxSigGeoCache
        ?.frames.length,
    ).toBeGreaterThanOrEqual(90);
    const firstPath = minEnv.sigSvgEl.children[0]!;
    expect(String(firstPath.style.animation ?? "")).toMatch(
      /^pmx-sig-ink 85ms linear [\d.]+s both$/,
    );
    // Double-rAF reveals and starts CSS ink cleanly from stroke 0 at the painted timestamp
    coldNow = 420;
    coldRafQueue.shift()?.();
    expect(minEnv.sigSvgEl.dataset.pmxSigInkState).toBe("paused");
    coldNow = 436;
    coldRafQueue.shift()?.();
    expect(minEnv.sigSvgEl.dataset.pmxSigInkState).toBe("playing");
    expect(minEnv.win.__pmxSigBootStartedAt).toBe(436);
    minEnv.win.__pmxBootSplashDispose?.();

    // Reduced motion keeps opacity = 1 with no CSS animation
    const rmInitEnv = createMockDomEnvironment({ webgl2Supported: false, reducedMotion: true });
    const rmInitSplash = new rmInitEnv.MockElement();
    rmInitSplash.id = PRISMUX_BOOT_SPLASH_ID;
    rmInitEnv.body.appendChild(rmInitSplash);
    NodeVM.runInNewContext(bootScript, {
      window: rmInitEnv.win,
      document: rmInitEnv.doc,
      navigator: { languages: ["en-US"], language: "en-US" },
      Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: "UTC" }) }) },
      performance: { now: () => 50 },
      requestAnimationFrame: vi.fn(() => 1),
      cancelAnimationFrame: vi.fn(),
      HTMLImageElement: rmInitEnv.MockElement,
      Element: rmInitEnv.MockElement,
      MutationObserver: undefined,
      Float32Array,
      Uint8Array,
      Math,
    });
    expect(rmInitEnv.sigSvgEl.children[0]?.style.opacity).toBe("1");
    expect(rmInitEnv.sigSvgEl.children[0]?.style.animation).toBeUndefined();
    rmInitEnv.win.__pmxBootSplashDispose?.();

    // 2. Settle gate + cachedBrandTarget re-measure + WAAPI glyph animation
    const env = createMockDomEnvironment({ webgl2Supported: false });
    const animateMock = vi.fn((_keyframes?: unknown, _options?: unknown) => ({
      cancel: vi.fn(),
      finish: vi.fn(),
    }));
    const brandWordmark = new env.MockElement();
    brandWordmark.textContent = "Prismux";
    (brandWordmark as unknown as { childNodes: unknown[] }).childNodes = [
      { nodeType: 3, textContent: "Prismux" },
    ];
    brandWordmark.getBoundingClientRect = () => ({
      left: 44,
      top: 14,
      right: 112,
      bottom: 34,
      width: 68,
      height: 20,
    });
    let brandVisible = false;
    (env.doc as unknown as { querySelectorAll: (sel: string) => unknown[] }).querySelectorAll = (
      sel: string,
    ) => {
      if (sel.includes("data-pmx-brand-wordmark") && brandVisible) {
        return [brandWordmark];
      }
      return [];
    };
    const origCreateElement = env.doc.createElement.bind(env.doc);
    env.doc.createElement = () => {
      const el = origCreateElement();
      (el as unknown as { animate: typeof animateMock }).animate = animateMock;
      return el;
    };

    const rafQueue: Array<{ id: number; cb: (ts: number) => void }> = [];
    let rafSeq = 0;
    const stepRaf = (ts: number) => {
      now = ts;
      const item = rafQueue.shift();
      if (item) item.cb(ts);
    };
    let now = 2500; // Cold launch already past liftAt (1.84s) -> initialElapsedSec clamps to 1.72s
    vi.stubGlobal("document", env.doc);
    vi.stubGlobal("window", {
      ...env.win,
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        fontFamily: "Inter",
        fontSize: "14px",
        fontWeight: "600",
        letterSpacing: "0px",
        lineHeight: "20px",
        color: "rgb(255, 255, 255)",
        textShadow: "none",
      }),
    });
    vi.stubGlobal("performance", { now: () => now });
    vi.stubGlobal("requestAnimationFrame", (cb: (ts: number) => void) => {
      const id = ++rafSeq;
      rafQueue.push({ id, cb });
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    });

    const overlay = new env.MockElement();
    overlay.id = PRISMUX_BOOT_SPLASH_ID;
    overlay.dataset.splashMode = "minimal";
    const events: string[] = [];
    const controller = mountMinimalSignatureSplash(overlay as unknown as HTMLElement, {
      resumeStartedAtMs: 0,
      onBeforeRevealWorkbench: () => events.push("reveal"),
      onComplete: () => events.push("complete"),
    });

    // Advance past liftAt via janky 40ms frames; settle gate MUST keep phase in "writing" during jank!
    let ts = 2500;
    for (let i = 0; i < 4; i += 1) {
      ts += 40;
      stepRaf(ts);
    }
    expect(overlay.dataset.pmxSigPhase).toBe("writing");

    // 2 consecutive clean frames (< 32ms) clear the settle gate and enter smoke phase!
    ts += 16;
    stepRaf(ts);
    expect(overlay.dataset.pmxSigPhase).toBe("writing");
    ts += 16;
    stepRaf(ts);
    expect(overlay.dataset.pmxSigPhase).toBe("smoke");

    // Brand wordmark was NOT found during initSmokePhase(); now mount it BEFORE initConvergePhase()!
    brandVisible = true;
    for (let i = 0; i < 20 && overlay.dataset.pmxSigPhase !== "converging"; i += 1) {
      ts += 16;
      stepRaf(ts);
    }
    expect(overlay.dataset.pmxSigPhase).toBe("converging");
    // All 7 letters driven via Web Animations API with compositor transform + opacity
    expect(animateMock).toHaveBeenCalledTimes(7);
    const firstKeyframes = animateMock.mock.calls[0]?.[0] as Array<Record<string, unknown>>;
    expect(Array.isArray(firstKeyframes)).toBe(true);
    expect(firstKeyframes[0]).toHaveProperty("transform");
    expect(firstKeyframes[0]).toHaveProperty("opacity");
    // Re-measured real brand target (found === true) keeps final glyph opacity at 1 (not faded out to 0!)
    expect(Number(firstKeyframes.at(-1)?.opacity)).toBeCloseTo(1, 2);
    controller.stop();

    // 3. PrismuxBootSplash dispatches prismux:boot-splash-complete on complete (NOT onBeforeRevealWorkbench),
    // and PrismuxRuntimeProvider defers hydrate() to prismux:boot-splash-complete
    expect(runtimeSrc).toContain("prismux:boot-splash-complete");
    expect(runtimeSrc).not.toContain("prismux:boot-splash-revealed");

    vi.useFakeTimers();
    const evEnv = createMockDomEnvironment({ webgl2Supported: false });
    const dispatchedEvents: string[] = [];
    (evEnv.win as unknown as { dispatchEvent: (ev: Event) => boolean }).dispatchEvent = (
      ev: Event,
    ) => {
      dispatchedEvents.push(ev.type);
      return true;
    };
    const evSplash = new evEnv.MockElement();
    evSplash.id = PRISMUX_BOOT_SPLASH_ID;
    evSplash.dataset.splashMode = "minimal";
    evEnv.body.appendChild(evSplash);
    evEnv.win.__pmxSigBootStartedAt = 0;
    let evNow = 0;
    vi.stubGlobal("document", evEnv.doc);
    vi.stubGlobal("window", evEnv.win);
    vi.stubGlobal("performance", { now: () => evNow });
    vi.stubGlobal("requestAnimationFrame", evEnv.win.requestAnimationFrame);
    vi.stubGlobal("cancelAnimationFrame", evEnv.win.cancelAnimationFrame);

    const dismissP = dismissPrismuxBootSplash();
    // Advance until reveal fires (around 1.42s), complete must NOT have fired yet!
    for (let i = 0; i < 94; i += 1) {
      evNow += 16;
      vi.advanceTimersByTime(16);
    }
    expect(dispatchedEvents).toContain("prismux:boot-splash-revealed");
    expect(dispatchedEvents).not.toContain("prismux:boot-splash-complete");

    // Advance through converge -> instant 0ms handoff completion (no extra post-converge stall)
    for (let i = 0; i < 45; i += 1) {
      evNow += 16;
      vi.advanceTimersByTime(16);
    }
    await dismissP;
    expect(dispatchedEvents).toContain("prismux:boot-splash-complete");
  });
});
