/* oxlint-disable prismux/no-untranslated-copy -- Prismux v5 unified subscription guard listener */
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { useStableCallback } from "../hooks/useStableCallback";
import { resolveAgentBrandId } from "./agentBrand";
import {
  PRISMUX_SUBSCRIPTION_BLOCKED_EVENT,
  SubscriptionOrchestrationBlockedDialog,
  extractSubscriptionOrchestrationBlockedError,
  resolveBlockedProviderInstanceId,
  type SubscriptionOrchestrationBlockedDetail,
} from "./SubscriptionOrchestrationBlockedDialog";
import { SUBSCRIPTION_WAIVER_ANCHOR_ID } from "./SubscriptionRiskWaiverSection";
import {
  PRISMUX_NAVIGATE_SETTINGS_EVENT,
  type PrismuxNavigateSettingsDetail,
} from "../components/threadTitleRegenerationToast";

const ANTIGRAVITY_PROVIDER_RE =
  /^(?:antigravity(?:[-_:\s].*)?|agy(?:[-_:\s].*)?|google[-_\s]?antigravity|personal[-_\s]?(?:antigravity|agy))$/i;

export function isAntigravityDispatchProvider(provider: string | null | undefined): boolean {
  if (typeof provider !== "string") return false;
  const trimmed = provider.trim();
  if (trimmed.length === 0) return false;
  return ANTIGRAVITY_PROVIDER_RE.test(trimmed) || resolveAgentBrandId(trimmed) === "antigravity";
}

/**
 * Chief v5 Subscription Orchestration Guard Listener.
 *
 * Legacy simulated-input / composer-draft hijacking (`stage_draft_only` / yellow draft banner)
 * has been completely retired in favor of native server-side Chief orchestration (`/api/internal/chief/*`
 * + `ChiefChannelToolkit`). This lightweight mount keeps the global
 * `SubscriptionOrchestrationBlockedDialog` active whenever Switch A, Switch B, or
 * `AGY_MULTI_USER_FORBIDDEN` blocks an orchestration attempt.
 */
export function PrismuxIpcDispatchBridge() {
  const router = useRouter();
  const [blockedDetail, setBlockedDetail] = useState<SubscriptionOrchestrationBlockedDetail | null>(
    null,
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to global subscription-blocked custom events
  useEffect(() => {
    const handleBlockedEvent = (event: Event) => {
      const rawDetail = (event as CustomEvent<unknown>).detail;
      const extracted = extractSubscriptionOrchestrationBlockedError(rawDetail);
      if (extracted) {
        setBlockedDetail(extracted);
      }
    };
    const handleNavigateSettings = (event: Event) => {
      const detail = (event as CustomEvent<PrismuxNavigateSettingsDetail | undefined>).detail;
      if (!detail?.to) return;
      void router.navigate({
        to: detail.to,
        search: {},
        ...(detail.hash ? { hash: detail.hash } : {}),
      });
    };
    window.addEventListener(PRISMUX_SUBSCRIPTION_BLOCKED_EVENT, handleBlockedEvent);
    window.addEventListener(PRISMUX_NAVIGATE_SETTINGS_EVENT, handleNavigateSettings);
    return () => {
      window.removeEventListener(PRISMUX_SUBSCRIPTION_BLOCKED_EVENT, handleBlockedEvent);
      window.removeEventListener(PRISMUX_NAVIGATE_SETTINGS_EVENT, handleNavigateSettings);
    };
  }, [router]);

  const handleConfigureApiMode = useStableCallback(
    (detail: SubscriptionOrchestrationBlockedDetail) => {
      setBlockedDetail(null);
      const instanceId = resolveBlockedProviderInstanceId(detail.providerId);
      void router.navigate({
        to: "/settings/providers",
        search: instanceId ? { instanceId } : {},
      });
    },
  );

  const handleOpenRiskWaiver = useStableCallback(
    (_detail: SubscriptionOrchestrationBlockedDetail) => {
      setBlockedDetail(null);
      void router.navigate({
        to: "/settings/providers",
        search: {},
        hash: SUBSCRIPTION_WAIVER_ANCHOR_ID,
      });
    },
  );

  return (
    <SubscriptionOrchestrationBlockedDialog
      detail={blockedDetail}
      onClose={() => setBlockedDetail(null)}
      onConfigureApi={handleConfigureApiMode}
      onOpenWaiver={handleOpenRiskWaiver}
    />
  );
}
