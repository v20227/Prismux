import "~/index.css";
import "@prismux/appearance/styles.css";

import {
  ChatAttachmentId,
  EnvironmentId,
  MessageId,
  PlanId,
  ThreadId,
  TurnItemId,
  type ChatAttachment,
  type OrchestrationV2ThreadProjection,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import { GTProvider } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER,
  loadRightPanelActivityOrder,
  RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEY,
  useRightPanelStore,
} from "~/rightPanelStore";
import { buildRightPanelActivityActions, RightPanelActivityBar } from "../RightPanelTabs";
import { m } from "~/i18n/messages";
import { render } from "../../../test/render";
import { SessionAssetsPanel } from "./SessionAssetsPanel";

vi.mock(import("~/assets/assetUrls"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useAssetUrls: (_envId: unknown, resources: ReadonlyArray<{ _tag: string }>) =>
      resources.map(() => null),
  };
});

const ENV_ID = EnvironmentId.make("env-assets-browser");
const THREAD_ID = ThreadId.make("thread-assets-browser");
const THREAD_REF = { environmentId: ENV_ID, threadId: THREAD_ID };

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

function utc(iso: string) {
  return DateTime.makeUnsafe(iso);
}

function resolveCssColorToRgb(color: string, backdrop?: string): [number, number, number] {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("2d canvas context unavailable");
  if (backdrop) {
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, 1, 1);
  }
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const pixel = ctx.getImageData(0, 0, 1, 1).data;
  return [pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function createRichAssetsProjection(extraDocs = 0): OrchestrationV2ThreadProjection {
  const pdfAttachment: ChatAttachment = {
    type: "file",
    id: ChatAttachmentId.make("att-pdf-browser"),
    name: "architecture-spec.pdf",
    mimeType: "application/pdf",
    sizeBytes: 148_000,
  };
  const videoAttachment: ChatAttachment = {
    type: "file",
    id: ChatAttachmentId.make("att-vid-browser"),
    name: "walkthrough.mp4",
    mimeType: "video/mp4",
    sizeBytes: 3_145_728,
  };
  const extraChanges = Array.from({ length: extraDocs }, (_, index) => ({
    operation: "create",
    path: `docs/chapter-${String(index + 1).padStart(2, "0")}.md`,
  }));

  return {
    thread: { id: THREAD_ID, title: "Assets browser verification" },
    runs: [],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [
      {
        id: MessageId.make("m-u1"),
        role: "user",
        text: "Review assets",
        attachments: [pdfAttachment, videoAttachment],
        createdAt: utc("2026-11-29T08:00:00Z"),
        updatedAt: utc("2026-11-29T08:00:00Z"),
      },
      {
        id: MessageId.make("m-a1"),
        role: "assistant",
        text: "已产出 [报表](exports/metrics.csv) 与截图 ![UI 预览](captures/ui-preview.png) 和坏链图 ![Missing](captures/missing.png)。",
        createdAt: utc("2026-11-29T09:10:00Z"),
        updatedAt: utc("2026-11-29T09:10:00Z"),
      },
    ],
    plans: [
      {
        id: PlanId.make("plan-1"),
        kind: "proposed_plan",
        status: "active",
        markdown: "# 会话资产实施计划\n\n- 文档、视频、图片三分类归集",
        createdAt: utc("2026-11-29T09:20:00Z"),
        updatedAt: utc("2026-11-29T09:20:00Z"),
      },
    ],
    turnItems: [
      {
        id: TurnItemId.make("fc-1"),
        threadId: THREAD_ID,
        type: "file_change",
        ordinal: 1,
        status: "completed",
        title: "Write docs",
        fileName: "docs/release-notes.md",
        newStr: "# Release Notes\n\nSession assets panel ready.",
        changes: [
          { operation: "create", path: "docs/release-notes.md" },
          { operation: "update", path: "apps/web/src/App.tsx" },
          { operation: "update", path: "apps/web/src/index.css" },
          ...extraChanges,
        ],
        startedAt: utc("2026-11-29T09:05:00Z"),
        completedAt: utc("2026-11-29T09:05:00Z"),
        updatedAt: utc("2026-11-29T09:05:00Z"),
      },
      {
        id: TurnItemId.make("tool-shot"),
        threadId: THREAD_ID,
        type: "dynamic_tool",
        ordinal: 2,
        status: "completed",
        title: "Desktop capture",
        toolName: "capture_screen",
        input: {},
        output: {
          content: [
            {
              type: "image",
              mimeType: "image/png",
              data: TINY_PNG_DATA_URL.slice("data:image/png;base64,".length),
            },
          ],
        },
        startedAt: utc("2026-11-29T09:15:00Z"),
        completedAt: utc("2026-11-29T09:15:00Z"),
        updatedAt: utc("2026-11-29T09:15:00Z"),
      },
    ],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: utc("2026-11-29T09:20:00Z"),
  } as unknown as OrchestrationV2ThreadProjection;
}

function acquireAssetsTestEnv(): Disposable {
  return {
    [Symbol.dispose]() {
      document.documentElement.classList.remove("dark");
      document.documentElement.removeAttribute("data-pmx-glass");
      document.documentElement.removeAttribute("data-pmx-glass-base");
      document.documentElement.removeAttribute("data-pmx-ui-colors");
      document.documentElement.style.removeProperty("--pmx-accent");
      document.documentElement.style.removeProperty("--primary-foreground");
      window.localStorage.removeItem(RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEY);
      window.localStorage.removeItem("prismux.rightPanel.activityOrder.v4");
      useRightPanelStore.getState().resetActivityBarOrder();
    },
  };
}

describe("SessionAssetsPanel & Activity Bar (Chromium browser verification)", () => {
  it("places session-assets at index 0 before pull-requests and migrates v4 storage cleanly in Chromium", async () => {
    using _env = acquireAssetsTestEnv();
    // Verify v4 custom storage migration inserts session-assets right before pull-requests
    window.localStorage.removeItem(RIGHT_PANEL_ACTIVITY_ORDER_STORAGE_KEY);
    window.localStorage.setItem(
      "prismux.rightPanel.activityOrder.v4",
      JSON.stringify([
        "diff",
        "files",
        "pull-requests",
        "terminal",
        "preview",
        "mobile-simulator",
        "side-chat",
      ]),
    );
    expect(loadRightPanelActivityOrder(window.localStorage)).toEqual([
      "diff",
      "files",
      "session-assets",
      "pull-requests",
      "terminal",
      "preview",
      "mobile-simulator",
      "side-chat",
    ]);

    // Render Activity Bar with default order and confirm DOM button order places session-assets first
    const onSessionAssets = vi.fn();
    const actions = buildRightPanelActivityActions({
      order: DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER,
      focusedSurfaceKind: "session-assets",
      resolveMessage: m,
      locale: "zh",
      availability: {
        sessionAssets: true,
        pullRequests: true,
        diff: true,
        files: true,
        terminal: true,
        preview: true,
        mobileSimulator: true,
        sideChat: true,
      },
      handlers: {
        onSessionAssets,
        onPullRequests: () => {},
        onDiff: () => {},
        onFiles: () => {},
        onTerminal: () => {},
        onPreview: () => {},
        onMobileSimulator: () => {},
        onSideChat: () => {},
      },
    });

    const host = document.createElement("div");
    host.style.cssText = "width: 640px;";
    await using screen = await render(
      <RightPanelActivityBar
        actions={actions}
        isCustomOrder={false}
        onReorder={() => {}}
        onResetOrder={() => {}}
      />,
      { container: host },
    );

    const renderedIds = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-activity-item]"),
    ).map((el) => el.getAttribute("data-activity-item"));
    expect(renderedIds[0]).toBe("session-assets");
    expect(renderedIds[1]).toBe("pull-requests");
    expect(renderedIds).toEqual([...DEFAULT_RIGHT_PANEL_ACTIVITY_ORDER]);

    await userEvent.click(screen.container.querySelector('[data-activity-item="session-assets"]')!);
    expect(onSessionAssets).toHaveBeenCalledTimes(1);
  });

  it("filters documents/videos/images, excludes code files, opens markdown/video/lightbox previews, and renders empty states", async () => {
    using _env = acquireAssetsTestEnv();
    const onOpenFile = vi.fn();
    const onOpenAttachment = vi.fn();
    const onCopyPath = vi.fn();
    const resolvedOverrides = new Map<string, string>([
      ["attachment:att-vid-browser", "https://cdn.example.com/walkthrough.mp4"],
      ["path:image:captures/ui-preview.png", TINY_PNG_DATA_URL],
    ]);

    const host = document.createElement("div");
    host.style.cssText = "width: 360px; height: 540px; display: flex; flex-direction: column;";
    await using screen = await render(
      <GTProvider locale="zh" translations={{}}>
        <SessionAssetsPanel
          environmentId={ENV_ID}
          threadRef={THREAD_REF}
          isServerThread
          projection={createRichAssetsProjection()}
          workspaceRoot="/work/prismux"
          resolvedUrlByIdOverride={resolvedOverrides}
          onOpenFile={onOpenFile}
          onOpenAttachment={onOpenAttachment}
          onCopyPath={onCopyPath}
        />
      </GTProvider>,
      { container: host },
    );

    // Source code files are excluded
    expect(screen.container.textContent).not.toContain("App.tsx");
    expect(screen.container.textContent).not.toContain("index.css");

    // Counts: 4 docs (plan-1, release-notes.md, architecture-spec.pdf, metrics.csv), 1 video, 3 images
    expect(
      screen.container.querySelector('[data-testid="session-assets-total-count"]')?.textContent,
    ).toBe("8");
    expect(
      screen.container.querySelector('[data-assets-filter="document"]')?.textContent,
    ).toContain("4");
    expect(screen.container.querySelector('[data-assets-filter="video"]')?.textContent).toContain(
      "1",
    );
    expect(screen.container.querySelector('[data-assets-filter="image"]')?.textContent).toContain(
      "3",
    );

    // Broken/unresolved image falls back cleanly to fallback icon tile
    expect(screen.container.querySelector('[data-asset-thumb-fallback="1"]')).not.toBeNull();

    // Filter to Documents and open Markdown preview dialog
    await userEvent.click(screen.container.querySelector('[data-assets-filter="document"]')!);
    expect(screen.container.querySelectorAll('[data-asset-card="document"]')).toHaveLength(4);
    expect(screen.container.querySelectorAll('[data-asset-card="image"]')).toHaveLength(0);

    const releaseDocBtn = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>(
        '[data-asset-card="document"] .pmx-assets-doc-main',
      ),
    ).find((el) => el.textContent?.includes("release-notes.md"));
    expect(releaseDocBtn).toBeDefined();
    await userEvent.click(releaseDocBtn!);
    await vi.waitFor(() => {
      const dialog = document.querySelector<HTMLElement>('[data-session-assets-doc-dialog="1"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain("Session assets panel ready.");
    });
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(document.querySelector('[data-session-assets-doc-dialog="1"]')).toBeNull();
    });

    // Filter to Videos and toggle inline <video controls preload="metadata" playsInline>
    await userEvent.click(screen.container.querySelector('[data-assets-filter="video"]')!);
    expect(screen.container.querySelectorAll('[data-asset-card="video"]')).toHaveLength(1);
    const playVideoBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-asset-card="video"] .pmx-assets-doc-main',
    )!;
    await userEvent.click(playVideoBtn);
    const videoEl = screen.container.querySelector<HTMLVideoElement>(
      '[data-asset-video-inline="1"] video',
    );
    expect(videoEl).not.toBeNull();
    expect(videoEl?.controls).toBe(true);
    expect(videoEl?.getAttribute("preload")).toBe("metadata");
    expect(videoEl?.playsInline).toBe(true);

    // Filter to Images and open image Lightbox dialog
    await userEvent.click(screen.container.querySelector('[data-assets-filter="image"]')!);
    expect(screen.container.querySelectorAll('[data-asset-card="image"]')).toHaveLength(3);
    const thumbBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-asset-card="image"] .pmx-assets-thumb-trigger',
    )!;
    await userEvent.click(thumbBtn);
    await vi.waitFor(() => {
      expect(document.querySelector('[data-session-assets-lightbox="1"]')).not.toBeNull();
    });
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => {
      expect(document.querySelector('[data-session-assets-lightbox="1"]')).toBeNull();
    });

    // Search filter narrows results and empty search shows graceful empty state
    await userEvent.click(screen.container.querySelector('[data-assets-filter="all"]')!);
    const searchInput = screen.container.querySelector<HTMLInputElement>(
      '[data-testid="session-assets-search"]',
    )!;
    await userEvent.fill(searchInput, "metrics");
    expect(screen.container.querySelectorAll("[data-asset-card]")).toHaveLength(1);

    await userEvent.fill(searchInput, "non-existent-asset-xyz");
    expect(screen.container.querySelector('[data-session-assets-empty="1"]')).not.toBeNull();
  });

  it("prevents scroll bleed beneath header, applies top-edge mask-image feather, enforces ZERO nested backdrop-filter, and meets WCAG >= 4.5:1 across themes", async () => {
    using _env = acquireAssetsTestEnv();
    const host = document.createElement("div");
    host.style.cssText = "width: 340px; height: 320px; display: flex; flex-direction: column;";
    document.documentElement.style.setProperty("--pmx-accent", "#1d4ed8");

    await using screen = await render(
      <GTProvider locale="zh" translations={{}}>
        <SessionAssetsPanel
          environmentId={ENV_ID}
          threadRef={THREAD_REF}
          isServerThread
          projection={createRichAssetsProjection(14)}
          workspaceRoot="/work/prismux"
        />
      </GTProvider>,
      { container: host },
    );

    const pane = screen.container.querySelector<HTMLElement>("[data-session-assets-panel='1']")!;
    const header = screen.container.querySelector<HTMLElement>("[data-session-assets-header='1']")!;
    const scroller = screen.container.querySelector<HTMLElement>(
      "[data-session-assets-scroll='1']",
    )!;

    // 1. Scroll container strictly sits below flex:none header (zero overlap / anti-bleed)
    const headerRect = header.getBoundingClientRect();
    const scrollRect = scroller.getBoundingClientRect();
    expect(scrollRect.top).toBeGreaterThanOrEqual(headerRect.bottom - 1);
    expect(scroller.scrollHeight).toBeGreaterThan(scroller.clientHeight);
    expect(scroller.getAttribute("data-scrolled")).toBe("0");

    // 2. Scrolling triggers top-edge feather mask-image and zero cards bleed beneath header
    scroller.scrollTop = 120;
    scroller.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => {
      expect(scroller.getAttribute("data-scrolled")).toBe("1");
    });
    const scrollStyle = getComputedStyle(scroller);
    const maskValue = scrollStyle.maskImage || scrollStyle.webkitMaskImage;
    expect(maskValue).toContain("linear-gradient");

    const headerHits = document.elementsFromPoint(
      headerRect.left + headerRect.width / 2,
      headerRect.top + headerRect.height / 2,
    );
    expect(headerHits.some((el) => el.hasAttribute("data-asset-card"))).toBe(false);

    // 3. ZERO nested backdrop-filter across the panel and all descendants
    const allNodes = [pane, ...Array.from(pane.querySelectorAll<HTMLElement>("*"))];
    for (const node of allNodes) {
      const style = getComputedStyle(node);
      expect(style.backdropFilter).toBe("none");
    }

    // 4. Light, Dark, Light Liquid Glass, and Dark Liquid Glass 4-state contrast & ZERO nested blur
    const titleEl = screen.container.querySelector<HTMLElement>(".pmx-assets-title")!;
    const lightFg = resolveCssColorToRgb(getComputedStyle(titleEl).color, "#ffffff");
    const lightBg = resolveCssColorToRgb(getComputedStyle(header).backgroundColor, "#ffffff");
    expect(contrastRatio(lightFg, lightBg)).toBeGreaterThanOrEqual(4.5);

    document.documentElement.classList.add("dark");
    const darkFg = resolveCssColorToRgb(getComputedStyle(titleEl).color, "#141518");
    const darkBg = resolveCssColorToRgb(getComputedStyle(header).backgroundColor, "#141518");
    expect(contrastRatio(darkFg, darkBg)).toBeGreaterThanOrEqual(4.5);

    // Dark Liquid Glass
    document.documentElement.setAttribute("data-pmx-glass", "1");
    expect(getComputedStyle(pane).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(pane).backdropFilter).toBe("none");
    const darkGlassFg = resolveCssColorToRgb(getComputedStyle(titleEl).color, "#10131a");
    const darkGlassBg = resolveCssColorToRgb(getComputedStyle(header).backgroundColor, "#10131a");
    expect(contrastRatio(darkGlassFg, darkGlassBg)).toBeGreaterThanOrEqual(4.5);

    // Light Liquid Glass
    document.documentElement.classList.remove("dark");
    expect(getComputedStyle(pane).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(getComputedStyle(pane).backdropFilter).toBe("none");
    const lightGlassFg = resolveCssColorToRgb(getComputedStyle(titleEl).color, "#eef2f6");
    const lightGlassBg = resolveCssColorToRgb(getComputedStyle(header).backgroundColor, "#eef2f6");
    expect(contrastRatio(lightGlassFg, lightGlassBg)).toBeGreaterThanOrEqual(4.5);

    // Light Liquid Glass + starry-violet substrate + custom UI colors: selected filter pill stays solid accent >= 4.5:1 without bottom-underline shadow
    document.documentElement.setAttribute("data-pmx-glass-base", "starry-violet");
    document.documentElement.setAttribute("data-pmx-ui-colors", "1");
    document.documentElement.style.setProperty("--pmx-accent", "#0078d4");
    document.documentElement.style.setProperty("--primary-foreground", "#ffffff");
    const activeFilterPill = screen.container.querySelector<HTMLElement>(
      '.pmx-assets-filter-pill[aria-selected="true"]',
    )!;
    const activePillStyle = getComputedStyle(activeFilterPill);
    expect(activePillStyle.boxShadow).toBe("none");
    expect(activePillStyle.backgroundImage).toBe("none");
    expect(activePillStyle.backdropFilter).toBe("none");
    const pillBg = resolveCssColorToRgb(activePillStyle.backgroundColor, "#eef2f6");
    const pillFg = resolveCssColorToRgb(
      activePillStyle.color,
      `rgb(${pillBg[0]}, ${pillBg[1]}, ${pillBg[2]})`,
    );
    expect(contrastRatio(pillFg, pillBg)).toBeGreaterThanOrEqual(4.5);
  });
});
