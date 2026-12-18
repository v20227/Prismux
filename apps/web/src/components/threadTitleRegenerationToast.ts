import { thrownErrorMessage } from "@prismux/client-runtime/errors";
import {
  parseTextGenerationBlockReason,
  type TextGenerationBlockReason,
  type ThreadTitleRegenerationOutcome,
} from "@prismux/core-contracts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@prismux/client-runtime/state/runtime";
import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { SUBSCRIPTION_WAIVER_ANCHOR_ID } from "../prismux/SubscriptionRiskWaiverSection";
import { stackedThreadToast, toastManager } from "./ui/toast";

export const PRISMUX_NAVIGATE_SETTINGS_EVENT = "prismux:navigate-settings";

export interface PrismuxNavigateSettingsDetail {
  readonly to: "/settings/providers" | "/settings/chat" | "/settings/about";
  readonly hash?: string;
}

export function requestPrismuxSettingsNavigation(detail: PrismuxNavigateSettingsDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PrismuxNavigateSettingsDetail>(PRISMUX_NAVIGATE_SETTINGS_EVENT, { detail }),
  );
}

const INITIAL_TITLE_BLOCKED_MUTE_STORAGE_KEY = "prismux:title-gen-blocked-muted:v1";
const shownInitialReasonsThisRuntime = new Set<TextGenerationBlockReason>();
const seenInitialRequestIds = new Set<string>();

function readMutedReasons(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(INITIAL_TITLE_BLOCKED_MUTE_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item): item is string => typeof item === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function muteReasonPermanently(reason: TextGenerationBlockReason): void {
  shownInitialReasonsThisRuntime.add(reason);
  if (typeof window === "undefined") return;
  try {
    const next = readMutedReasons();
    next.add(reason);
    window.localStorage.setItem(INITIAL_TITLE_BLOCKED_MUTE_STORAGE_KEY, JSON.stringify([...next]));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

/** @internal Exposed for deterministic unit testing. */
export function resetInitialTitleBlockedToastMemory(): void {
  shownInitialReasonsThisRuntime.clear();
  seenInitialRequestIds.clear();
}

export function describeTitleGenerationBlockReason(reason: TextGenerationBlockReason): {
  readonly title: string;
  readonly description: string;
  readonly showWaiverAction: boolean;
} {
  switch (reason) {
    case "antigravity_waiver_required":
      return {
        title: m(msg("Auto-titling paused for Antigravity")),
        description: m(
          msg(
            "Antigravity automated text generation is locked by default. Configure a lightweight standalone text generator API for thread titles, or enable controlled Antigravity mode in Subscription Risk Waiver.",
          ),
        ),
        showWaiverAction: true,
      };
    case "antigravity_profile_hooks_or_mcp":
      return {
        title: m(msg("Antigravity cannot auto-title with global hooks or MCP")),
        description: m(
          msg(
            "Global hooks or MCP configuration was detected in your Antigravity profile, so Antigravity cannot run tool-free thread naming directly. Configure a lightweight standalone text generator API to handle thread titles automatically.",
          ),
        ),
        showWaiverAction: false,
      };
    case "google_subscription_blocked":
      return {
        title: m(msg("Auto-titling unavailable on personal Google OAuth")),
        description: m(
          msg(
            "Personal Google OAuth / AI Ultra models require a full agent loop and cannot run background text generation. Configure a lightweight standalone text generator API for automatic thread titles.",
          ),
        ),
        showWaiverAction: false,
      };
    case "pi_extension_model_unsupported":
      return {
        title: m(msg("Extension model cannot auto-title")),
        description: m(
          msg(
            "This Pi extension model cannot run under background no-extensions mode for thread naming. Configure a standalone text generator API or switch to a non-extension model.",
          ),
        ),
        showWaiverAction: false,
      };
  }
}

type TitleRegenerationResult = AtomCommandResult<ThreadTitleRegenerationOutcome | null, unknown>;

interface FailureEntry {
  readonly message: string;
  readonly blockedReason: TextGenerationBlockReason | null;
}

function extractFailure(result: TitleRegenerationResult): FailureEntry | null {
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) return null;
    const error = squashAtomCommandFailure(result);
    const message = thrownErrorMessage(error, m) ?? m(msg("An error occurred."));
    return {
      message,
      blockedReason: parseTextGenerationBlockReason(message),
    };
  }
  if (result.value?.status === "failed") {
    const message = result.value.message ?? m(msg("Title generation failed."));
    return {
      message,
      blockedReason:
        result.value.blockedReason ?? parseTextGenerationBlockReason(result.value.message),
    };
  }
  return null;
}

function isKept(result: TitleRegenerationResult): boolean {
  return result._tag === "Success" && result.value?.status === "unchanged";
}

export function titleRegenerationToast(results: ReadonlyArray<TitleRegenerationResult>) {
  const failures = results.flatMap((result) => {
    const entry = extractFailure(result);
    return entry === null ? [] : [entry];
  });
  if (failures.length > 0) {
    const primary = failures[0]!;
    if (results.length === 1 && primary.blockedReason !== null) {
      const guidance = describeTitleGenerationBlockReason(primary.blockedReason);
      return stackedThreadToast({
        type: "error",
        title: guidance.title,
        description: guidance.description,
        actionProps: {
          children: m(msg("Configure text generator")),
          onClick: () =>
            requestPrismuxSettingsNavigation({
              to: "/settings/providers",
              hash: "text-generation-model",
            }),
        },
        data: {
          dedupeKey: `title-regen-blocked:${primary.blockedReason}`,
          hideCopyButton: true,
          ...(guidance.showWaiverAction
            ? {
                secondaryActionProps: {
                  children: m(msg("View subscription guardrail")),
                  onClick: () =>
                    requestPrismuxSettingsNavigation({
                      to: "/settings/providers",
                      hash: SUBSCRIPTION_WAIVER_ANCHOR_ID,
                    }),
                },
              }
            : {}),
        },
      });
    }
    return stackedThreadToast({
      type: "error",
      title:
        results.length === 1
          ? m(msg("Failed to regenerate thread title"))
          : m(
              msg(
                "{total, plural, one {Failed to regenerate {failed} of {total} thread titles} other {Failed to regenerate {failed} of {total} thread titles}}",
                {
                  failed: failures.length,
                  total: results.length,
                },
              ),
            ),
      description: primary.message,
    });
  }
  const kept = results.filter(isKept).length;
  if (kept === 0) return null;
  if (results.length === 1) {
    return stackedThreadToast({
      type: "info",
      title: m(msg("Title kept")),
      description: m(msg("The current title already fits this thread.")),
    });
  }
  return stackedThreadToast({
    type: "info",
    title:
      kept === results.length
        ? m(msg("Titles kept"))
        : m(
            msg(
              "{total, plural, one {Kept {kept} of {total} titles} other {Kept {kept} of {total} titles}}",
              { kept, total: results.length },
            ),
          ),
    description:
      kept === results.length
        ? m(msg("The current titles already fit these threads."))
        : m(msg("Those titles already fit their threads.")),
  });
}

/**
 * Surfaces a gentle, one-time-per-reason guidance toast (6s, with persistent mute)
 * when an initial turn's automatic thread titling hits a deterministic policy/profile block.
 */
export function maybeShowInitialTitleBlockedToast(
  reason: TextGenerationBlockReason,
  requestId: string,
): boolean {
  if (seenInitialRequestIds.has(requestId)) return false;
  seenInitialRequestIds.add(requestId);
  if (shownInitialReasonsThisRuntime.has(reason)) return false;
  if (readMutedReasons().has(reason)) return false;
  shownInitialReasonsThisRuntime.add(reason);

  const guidance = describeTitleGenerationBlockReason(reason);
  let toastId: string | null = null;
  toastId = toastManager.add(
    stackedThreadToast({
      type: "warning",
      title: guidance.title,
      description: guidance.description,
      actionProps: {
        children: m(msg("Configure text generator")),
        onClick: () => {
          requestPrismuxSettingsNavigation({
            to: "/settings/providers",
            hash: "text-generation-model",
          });
          if (toastId) toastManager.close(toastId);
        },
      },
      data: {
        category: "warning",
        dedupeKey: `initial-title-blocked:${reason}`,
        ...(guidance.showWaiverAction
          ? {
              additionalActions: [
                {
                  id: "view-waiver",
                  props: {
                    children: m(msg("View subscription guardrail")),
                    onClick: () => {
                      requestPrismuxSettingsNavigation({
                        to: "/settings/providers",
                        hash: SUBSCRIPTION_WAIVER_ANCHOR_ID,
                      });
                      if (toastId) toastManager.close(toastId);
                    },
                  },
                },
              ],
            }
          : {}),
        secondaryActionProps: {
          children: m(msg("Don't remind again")),
          onClick: () => {
            muteReasonPermanently(reason);
            if (toastId) toastManager.close(toastId);
          },
        },
        secondaryActionVariant: "ghost",
      },
    }),
  );
  return true;
}
