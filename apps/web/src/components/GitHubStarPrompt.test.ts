import { EnvironmentId } from "@prismux/core-contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { toastManager } from "./ui/toast";

const { add, update, close, openExternal, confettiMock, commands, starred, page } = vi.hoisted(
  () => ({
    add: vi.fn<typeof toastManager.add>(() => "star-toast-id"),
    update: vi.fn<typeof toastManager.update>(),
    close: vi.fn<typeof toastManager.close>(),
    openExternal: vi.fn(async (_url: string) => {}),
    confettiMock: vi.fn(),
    commands: { checkStarred: {}, star: {} },
    starred: { value: false, failed: false, starWorks: true, duringCheck: () => {} },
    page: {
      focused: true,
      activeElement: null as { matches: (selector: string) => boolean } | null,
      events: new EventTarget(),
    },
  }),
);
vi.mock("canvas-confetti", () => ({ default: confettiMock }));
vi.mock("./ui/toast", () => ({ toastManager: { add, update, close } }));
vi.mock("../localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("../state/sourceControl", () => ({ sourceControlEnvironment: commands }));
vi.mock("@prismux/client-runtime/state/runtime", () => ({
  runAtomCommand: async (_registry: unknown, command: unknown) => {
    if (command === commands.star) return { _tag: "Success", value: starred.starWorks };
    starred.duringCheck();
    return starred.failed ? { _tag: "Failure" } : { _tag: "Success", value: starred.value };
  },
}));

const environmentId = EnvironmentId.make("environment-1");
const IDLE_MS = 30_000;

function setup({ sent = 0, writable = true, alreadyStarred = false } = {}) {
  add.mockReset();
  add.mockReturnValue("star-toast-id");
  update.mockReset();
  close.mockReset();
  openExternal.mockClear();
  confettiMock.mockClear();
  starred.value = alreadyStarred;
  starred.failed = false;
  starred.starWorks = true;
  starred.duringCheck = () => {};
  page.focused = true;
  page.activeElement = null;
  page.events = new EventTarget();
  const store = new Map([["prismux:github-star-prompt:sent", String(sent)]]);
  vi.stubGlobal("document", {
    hasFocus: () => page.focused,
    querySelector: (selector: string) =>
      selector.includes("github-star-prompt")
        ? {
            getBoundingClientRect: () => ({ left: 1080, top: 680, width: 360, height: 120 }),
          }
        : null,
    get activeElement() {
      return page.activeElement;
    },
  });
  vi.stubGlobal("window", {
    innerWidth: 1440,
    innerHeight: 900,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    addEventListener: page.events.addEventListener.bind(page.events),
    removeEventListener: page.events.removeEventListener.bind(page.events),
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (!writable) throw new Error("QuotaExceededError");
        store.set(key, value);
      },
    },
  });
  return store;
}

// A fresh module import stands in for an app reload; storage survives it.
async function startSession() {
  vi.resetModules();
  const session = await import("./GitHubStarPrompt");
  return {
    // Sends a prompt, then leaves the page idle long enough to ask.
    send: async () => {
      const sent = session.recordPromptSent(environmentId);
      await vi.advanceTimersByTimeAsync(IDLE_MS);
      await sent;
    },
    sendWithoutWaiting: () => void session.recordPromptSent(environmentId),
  };
}

// The toast's handlers ignore their click event.
const click = (props: unknown) => (props as { onClick: () => unknown }).onClick();

describe("recordPromptSent", () => {
  vi.useFakeTimers();

  it("asks only after the focused page is idle", async () => {
    setup({ sent: 5 });
    (await startSession()).sendWithoutWaiting();
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    page.events.dispatchEvent(new Event("keydown"));
    await vi.advanceTimersByTimeAsync(IDLE_MS - 1);
    expect(add).not.toHaveBeenCalled();

    page.focused = false;
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(add).not.toHaveBeenCalled();

    page.focused = true;
    page.activeElement = { matches: (selector) => selector.includes("iframe") };
    page.events.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(add).not.toHaveBeenCalled();

    page.activeElement = null;
    page.events.dispatchEvent(new Event("pointerdown"));
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    expect(add).toHaveBeenCalledOnce();
    expect(add.mock.lastCall?.[0]).toMatchObject({
      timeout: 10_000,
      data: {
        category: "star",
        toastDomId: "github-star-prompt",
      },
    });
    vi.unstubAllGlobals();
  });

  it("asks after five prompts, once per session, and never again once closed", async () => {
    setup();
    let session = await startSession();
    for (let sent = 0; sent < 5; sent++) await session.send();
    expect(add).not.toHaveBeenCalled();

    await session.send();
    await session.send();
    expect(add).toHaveBeenCalledOnce();

    session = await startSession();
    await session.send();
    expect(add).toHaveBeenCalledTimes(2);

    add.mock.lastCall?.[0].onClose?.();
    session = await startSession();
    for (let sent = 0; sent < 10; sent++) await session.send();
    expect(add).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("never asks when a dismissal could not be saved", async () => {
    setup({ sent: 5, writable: false });
    await (await startSession()).send();
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("never asks once the environment's GitHub account starred the repo", async () => {
    setup({ sent: 5, alreadyStarred: true });
    await (await startSession()).send();
    starred.value = false;
    await (await startSession()).send();
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("skips an unavailable server check without permanently dismissing", async () => {
    const store = setup({ sent: 5 });
    starred.failed = true;
    await (await startSession()).send();
    expect(add).not.toHaveBeenCalled();
    expect(store.has("prismux:github-star-prompt:dismissed")).toBe(false);
    starred.failed = false;
    await (await startSession()).send();
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never asks when another tab dismisses it during the star check", async () => {
    const store = setup({ sent: 5 });
    starred.duringCheck = () => store.set("prismux:github-star-prompt:dismissed", "true");
    await (await startSession()).send();
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("celebrates with dual-wave bottom-right confetti on BOTH API star and browser fallback", async () => {
    const store = setup({ sent: 5 });
    await (await startSession()).send();
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(200);
    expect(update.mock.lastCall?.[1]).toMatchObject({
      type: "success",
      title: "Thanks for the star!",
      timeout: 4_000,
    });
    expect(store.get("prismux:github-star-prompt:dismissed")).toBe("true");
    expect(openExternal).not.toHaveBeenCalled();
    expect(confettiMock).toHaveBeenCalledTimes(2);
    const wave1 = confettiMock.mock.calls[0]?.[0] as { origin: { x: number; y: number } };
    expect(wave1.origin.x).toBeGreaterThan(0.7);
    expect(wave1.origin.y).toBeGreaterThan(0.7);

    // Browser fallback path ALSO thanks in place and launches dual-wave bottom-right confetti!
    setup({ sent: 5 });
    starred.starWorks = false;
    await (await startSession()).send();
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(200);
    expect(openExternal).toHaveBeenCalledWith("https://github.com/Fish-under-sea/Prismux");
    expect(update.mock.lastCall?.[1]).toMatchObject({
      type: "success",
      title: "Thanks for the star!",
      timeout: 4_000,
    });
    expect(confettiMock).toHaveBeenCalledTimes(2);

    // Expired user activation path asks for explicit click then celebrates + opens GitHub.
    setup({ sent: 5 });
    starred.starWorks = false;
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    await (await startSession()).send();
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    const fallback = update.mock.lastCall?.[1];
    expect(fallback).toMatchObject({ actionProps: { children: "Open GitHub" } });
    expect(openExternal).not.toHaveBeenCalled();
    click(typeof fallback === "object" ? fallback.actionProps : undefined);
    await vi.advanceTimersByTimeAsync(200);
    expect(openExternal).toHaveBeenCalledOnce();
    expect(confettiMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
