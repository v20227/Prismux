import { type EnvironmentId, SourceControlProviderKind } from "@prismux/core-contracts";
import { runAtomCommand } from "@prismux/client-runtime/state/runtime";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";
import { StarIcon } from "lucide-react";

import { m } from "../i18n/messages";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { sourceControlEnvironment } from "../state/sourceControl";
import { toastManager } from "./ui/toast";
import { TOAST_DEFAULT_TTL_MS } from "./ui/toastLifecycle";

// Separate keys so a count written by another tab can never undo a dismissal.
const SENT_KEY = "prismux:github-star-prompt:sent";
const DISMISSED_KEY = "prismux:github-star-prompt:dismissed";
const REPOSITORY = "Fish-under-sea/Prismux";
const PROMPTS_BEFORE_ASKING = 5;
const IDLE_MS = 30_000;
const STAR_TOAST_DOM_ID = "github-star-prompt";
// User-driven actions (send, navigate, type, scroll) start with one of these; touch fires pointerdown.
const ACTIVITY_EVENTS = ["pointerdown", "keydown", "wheel", "focus"] as const;

let shownThisSession = false;

function dismiss() {
  try {
    setLocalStorageItem(DISMISSED_KEY, true, Schema.Boolean);
  } catch {}
}

export function resolveStarConfettiOrigin(): { readonly x: number; readonly y: number } {
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    const el =
      typeof document.querySelector === "function"
        ? document.querySelector<HTMLElement>(`[data-toast-id="${STAR_TOAST_DOM_ID}"]`)
        : null;
    if (el && window.innerWidth > 0 && window.innerHeight > 0) {
      const rect = el.getBoundingClientRect();
      return {
        x: Math.min(0.95, Math.max(0.05, (rect.left + rect.width * 0.5) / window.innerWidth)),
        y: Math.min(0.95, Math.max(0.05, (rect.top + rect.height * 0.35) / window.innerHeight)),
      };
    }
  }
  return { x: 0.86, y: 0.86 };
}

// Dual-wave confetti bursting up-left from the bottom-right star prompt card.
// The library loads lazily only on click, and its canvas tears down automatically.
function celebrateStar() {
  void import("canvas-confetti")
    .then(({ default: confetti }) => {
      const origin = resolveStarConfettiOrigin();
      void confetti({
        particleCount: 110,
        angle: 118,
        spread: 78,
        startVelocity: 46,
        gravity: 1.15,
        ticks: 160,
        scalar: 1.0,
        origin,
        disableForReducedMotion: true,
      });
      if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
        window.setTimeout(() => {
          void confetti({
            particleCount: 65,
            angle: 105,
            spread: 110,
            startVelocity: 34,
            gravity: 1.05,
            ticks: 140,
            scalar: 0.85,
            origin: {
              x: Math.max(0.1, origin.x - 0.04),
              y: Math.max(0.1, origin.y - 0.06),
            },
            disableForReducedMotion: true,
          });
        }, 180);
      }
    })
    .catch(() => undefined);
}

// Every close path, including timeout & both buttons, runs `dismiss` so we never nag again.
function showStarPrompt(environmentId: EnvironmentId) {
  const close = () => {
    dismiss();
    toastManager.close(id);
  };
  const celebrateAndThankInPlace = () => {
    dismiss();
    // Thank them in place: a closing and opening toast would slide under the confetti.
    toastManager.update(id, {
      type: "success",
      title: m(msg("Thanks for the star!")),
      description: m(msg("It really helps Prismux grow.")),
      timeout: TOAST_DEFAULT_TTL_MS.success,
      actionProps: undefined,
      data: {
        category: "success",
        toastDomId: STAR_TOAST_DOM_ID,
      },
    });
    celebrateStar();
  };
  const openInBrowser = () => {
    celebrateAndThankInPlace();
    void readLocalApi()
      ?.shell.openExternal(`https://github.com/${REPOSITORY}`)
      .catch(() => undefined);
  };
  const starInPlace = async () => {
    toastManager.update(id, {
      actionProps: { children: m(msg("Starring…")), disabled: true },
      timeout: TOAST_DEFAULT_TTL_MS.star,
    });
    if (await starRepository(environmentId)) {
      celebrateAndThankInPlace();
      return;
    }
    // Browsers block new tabs once the click's activation expires; desktop opens through its bridge.
    if (window.desktopBridge || navigator.userActivation?.isActive !== false) {
      openInBrowser();
      return;
    }
    toastManager.update(id, {
      actionProps: { children: m(msg("Open GitHub")), onClick: openInBrowser },
      timeout: TOAST_DEFAULT_TTL_MS.star,
    });
  };
  const id = toastManager.add({
    title: m(msg("Enjoying Prismux?")),
    description: m(msg("Give us a star on GitHub to let us know!")),
    timeout: TOAST_DEFAULT_TTL_MS.star,
    onClose: dismiss,
    actionProps: { children: m(msg("Star on GitHub")), onClick: () => void starInPlace() },
    data: {
      category: "star",
      toastDomId: STAR_TOAST_DOM_ID,
      dedupeKey: STAR_TOAST_DOM_ID,
      actionLayout: "stacked-end",
      leadingIcon: <StarIcon aria-hidden className="size-4 text-warning-foreground" />,
      secondaryActionProps: { children: m(msg("Dismiss")), onClick: close },
      secondaryActionVariant: "ghost",
      onClose: dismiss,
    },
  });
}

// Resolves after IDLE_MS without input while this window has focus.
function waitForIdle() {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        // Input inside another app or an embedded frame never reaches us; the next focus restarts.
        if (!document.hasFocus() || document.activeElement?.matches("iframe, webview")) return;
        for (const type of ACTIVITY_EVENTS) window.removeEventListener(type, restart, true);
        resolve();
      }, IDLE_MS);
    };
    for (const type of ACTIVITY_EVENTS) {
      window.addEventListener(type, restart, { capture: true, passive: true });
    }
    restart();
  });
}

// The server's GitHub account stands in for the user's; it may not be theirs on a shared server.
const starInput = (environmentId: EnvironmentId) => ({
  environmentId,
  input: {
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    repository: REPOSITORY,
  },
});

async function alreadyStarred(environmentId: EnvironmentId) {
  const result = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.checkStarred,
    starInput(environmentId),
    { label: "check GitHub star", reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success" ? result.value : undefined;
}

async function starRepository(environmentId: EnvironmentId) {
  const result = await runAtomCommand(
    appAtomRegistry,
    sourceControlEnvironment.star,
    starInput(environmentId),
    { label: "star on GitHub", reportFailure: false, reportDefect: false },
  );
  return result._tag === "Success" && result.value;
}

/**
 * Counts a sent prompt. After more than five, asks once per session for a star until dismissed,
 * unless the environment's GitHub account already starred the repo. Waits until the user is idle.
 */
export async function recordPromptSent(environmentId: EnvironmentId): Promise<void> {
  if (shownThisSession) return;
  try {
    if (getLocalStorageItem(DISMISSED_KEY, Schema.Boolean)) return;
    const sent = (getLocalStorageItem(SENT_KEY, Schema.Number) ?? 0) + 1;
    setLocalStorageItem(SENT_KEY, sent, Schema.Number);
    if (sent <= PROMPTS_BEFORE_ASKING) return;
  } catch {
    // Storage that cannot be read or written could not keep a dismissal, so never ask.
    return;
  }
  shownThisSession = true;
  const starred = await alreadyStarred(environmentId);
  if (starred === undefined) return;
  if (starred) return dismiss();
  await waitForIdle();
  try {
    // Another tab can dismiss while the check or the idle wait runs.
    if (getLocalStorageItem(DISMISSED_KEY, Schema.Boolean)) return;
  } catch {
    return;
  }
  showStarPrompt(environmentId);
}
