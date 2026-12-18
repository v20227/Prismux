import {
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@prismux/core-contracts";
import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { memo, useRef, useState, useSyncExternalStore } from "react";
import { InfoIcon, XIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button, InlineButton } from "../ui/button";
import { m, type MessageResolver } from "../../i18n/messages";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { RefreshIcon } from "../ui/refresh-icon";
import { isProviderConfirmedNotInstalled } from "../settings/providerStatus";
import { toastManager } from "../ui/toast";
import { TOAST_DEFAULT_TTL_MS } from "../ui/toastLifecycle";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

function getIncompatibleVersion(status: ServerProvider) {
  const compatibility = status.compatibilityAdvisory;
  if (status.status === "error" && status.auth.status === "unauthenticated") return null;
  return compatibility?.status === "broken" ||
    (status.status === "ready" && compatibility?.status === "unsupported")
    ? compatibility
    : null;
}

export function getProviderStatusBannerKey(status: ServerProvider | null): string | null {
  if (!status || !status.enabled || status.status === "disabled") return null;
  const incompatible = getIncompatibleVersion(status);
  if (incompatible) {
    return [
      status.instanceId,
      incompatible.status,
      status.version ?? "",
      incompatible.message ?? "",
    ].join("\u0000");
  }
  if (status.status === "ready") return null;
  // Antigravity validates credentials at session start; unknown restart auth is not failure.
  if (
    status.driver === "antigravity" &&
    status.installed &&
    status.status === "warning" &&
    status.auth.status === "unknown"
  ) {
    return null;
  }
  return [status.instanceId, status.status, status.auth.status, status.message ?? ""].join(
    "\u0000",
  );
}

export function shouldShowProviderStatusBanner(
  status: ServerProvider | null,
  isDismissed: boolean,
): boolean {
  return getProviderStatusBannerKey(status) !== null && !isDismissed;
}

// Built-in instance ids such as `codex` repeat across environments.
export function getProviderStatusDismissalKey(
  environmentId: string | undefined,
  status: ServerProvider | null,
): string | null {
  const bannerKey = getProviderStatusBannerKey(status);
  return bannerKey === null ? null : `${environmentId ?? ""}\u0000${bannerKey}`;
}

// A dismissal lasts the session, not one view, so opening another thread cannot bring it back.
const sessionDismissedProviderStatusBannerKeys = new Set<string>();
const dismissalListeners = new Set<() => void>();

export function dismissProviderStatusBannerForSession(bannerKey: string | null): void {
  if (bannerKey === null || sessionDismissedProviderStatusBannerKeys.has(bannerKey)) return;
  sessionDismissedProviderStatusBannerKeys.add(bannerKey);
  for (const listener of dismissalListeners) listener();
}

export function isProviderStatusBannerDismissedForSession(bannerKey: string | null): boolean {
  return bannerKey !== null && sessionDismissedProviderStatusBannerKeys.has(bannerKey);
}

function subscribeToDismissals(listener: () => void) {
  dismissalListeners.add(listener);
  return () => dismissalListeners.delete(listener);
}

export function useProviderStatusBannerDismissed(bannerKey: string | null): boolean {
  return useSyncExternalStore(subscribeToDismissals, () =>
    isProviderStatusBannerDismissedForSession(bannerKey),
  );
}

export function hasProviderSetup(status: ServerProvider): boolean {
  return (
    status.driver === "antigravity" ||
    status.setup?.canAuthenticate === true ||
    status.setup?.canInstall === true
  );
}

/**
 * Classifies whether a provider status genuinely blocks sending prompts
 * (not installed, unauthenticated, broken CLI version, or hard error).
 * Blocking statuses anchor inline above the composer (`ComposerBannerStack`);
 * non-blocking warnings route to the 6s bottom-right notification center.
 */
export function isBlockingProviderStatus(status: ServerProvider | null): boolean {
  if (!status || getProviderStatusBannerKey(status) === null) return false;
  if (isProviderConfirmedNotInstalled(status)) return true;
  if (status.auth.status === "unauthenticated") return true;
  if (status.compatibilityAdvisory?.status === "broken") return true;
  return status.status === "error";
}

function ProviderComposerRefreshButton({
  environmentId,
  instanceId,
  providerName,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providerName: string;
}) {
  const gt = useGT();
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    label: "Refresh provider status",
  });
  const refreshingRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (!canRefresh || refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    await refreshProviders({
      environmentId,
      input: { instanceId, refreshModels: true },
    });
    refreshingRef.current = false;
    setIsRefreshing(false);
  };

  return (
    <Button
      aria-label={gt("Refresh {provider} provider status", { provider: providerName })}
      disabled={!canRefresh || isRefreshing}
      onClick={() => void handleRefresh()}
      size="xs"
      variant="outline"
    >
      <RefreshIcon />
      {isRefreshing ? gt("Refreshing...") : gt("Refresh")}
    </Button>
  );
}

/**
 * Builds an inline `ComposerBannerStackItem` for a blocking provider status
 * (uninstalled, unauthenticated, broken version, or error).
 */
export function buildBlockingProviderComposerBannerItem(input: {
  readonly environmentId: EnvironmentId;
  readonly status: ServerProvider;
  readonly onDismiss: () => void;
  readonly onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  readonly resolve?: MessageResolver;
}): ComposerBannerStackItem {
  const resolve = input.resolve ?? m;
  const { status } = input;
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const isUnauthenticated = status.status === "error" && status.auth.status === "unauthenticated";
  const incompatible = getIncompatibleVersion(status);
  const title = isUnauthenticated
    ? resolve(msg("{provider} is unauthenticated", { provider: providerName }))
    : incompatible
      ? incompatible.status === "broken"
        ? resolve(
            msg("{provider} {version} is known to be broken", {
              provider: providerName,
              version: status.version ?? "",
            }),
          )
        : resolve(
            msg("{provider} {version} is unsupported", {
              provider: providerName,
              version: status.version ?? "",
            }),
          )
      : resolve(msg("{provider} provider status", { provider: providerName }));
  const message = incompatible?.message ?? getProviderStatusMessage(status, resolve);

  return {
    id: `provider-status:${status.instanceId}`,
    variant: "error",
    group: "attention",
    icon: <InfoIcon />,
    title,
    description: message,
    actions: (
      <>
        {input.onOpenProviderSetup && hasProviderSetup(status) ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => input.onOpenProviderSetup?.(status.instanceId)}
          >
            {resolve(msg("Open provider setup"))}
          </Button>
        ) : null}
        <ProviderComposerRefreshButton
          environmentId={input.environmentId}
          instanceId={status.instanceId}
          providerName={providerName}
        />
      </>
    ),
    onDismiss: input.onDismiss,
  };
}

/**
 * Surfaces a non-blocking provider warning through the unified 6s bottom-right notification center.
 */
export function pushNonBlockingProviderWarningToast(input: {
  readonly dismissalKey: string;
  readonly status: ServerProvider;
  readonly onDismiss: () => void;
  readonly onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  readonly resolve?: MessageResolver;
}): string {
  const resolve = input.resolve ?? m;
  const { status } = input;
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const incompatible = getIncompatibleVersion(status);
  const title = incompatible
    ? resolve(
        msg("{provider} {version} is unsupported", {
          provider: providerName,
          version: status.version ?? "",
        }),
      )
    : resolve(msg("{provider} provider status", { provider: providerName }));
  const message = incompatible?.message ?? getProviderStatusMessage(status, resolve);

  return toastManager.add({
    type: "warning",
    title,
    description: message,
    timeout: TOAST_DEFAULT_TTL_MS.warning,
    ...(input.onOpenProviderSetup && hasProviderSetup(status)
      ? {
          actionProps: {
            children: resolve(msg("Open provider setup")),
            onClick: () => input.onOpenProviderSetup?.(status.instanceId),
          },
        }
      : {}),
    data: {
      category: "warning",
      dedupeKey: `provider-warning:${input.dismissalKey}`,
      actionLayout: "stacked-end",
      onClose: input.onDismiss,
    },
  });
}

/** Components pass `useMessages()` so the message follows a language switch. */
export function getProviderStatusMessage(
  status: ServerProvider,
  resolve: MessageResolver = m,
): string {
  if (
    status.auth.status !== "unauthenticated" &&
    status.compatibilityAdvisory?.status === "broken" &&
    status.compatibilityAdvisory.message
  ) {
    return status.compatibilityAdvisory.message;
  }
  if (status.message) return status.message;
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  if (isProviderConfirmedNotInstalled(status) && hasProviderSetup(status)) {
    return resolve(
      msg("Open provider setup to install {provider} on this environment.", {
        provider: formatProviderDriverKindLabel(status.driver),
      }),
    );
  }
  if (status.auth.status === "unauthenticated") {
    if (hasProviderSetup(status)) {
      return status.driver === "antigravity"
        ? resolve(
            msg("Sign in with local 'agy' CLI in a terminal, then sync models in provider setup."),
          )
        : resolve(msg("Open provider setup to sign in."));
    }
    return resolve(msg("Sign in via the CLI to authenticate again."));
  }
  return status.status === "ready"
    ? resolve(msg("No models are available for this provider."))
    : status.status === "error"
      ? resolve(msg("{provider} provider is unavailable.", { provider: providerName }))
      : resolve(msg("{provider} provider has limited availability.", { provider: providerName }));
}

export const ProviderStatusBanner = memo(function ProviderStatusBanner({
  environmentId,
  onDismiss,
  onOpenProviderSetup,
  status,
}: {
  environmentId: EnvironmentId;
  onDismiss: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  status: ServerProvider | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    label: "Refresh provider status",
  });
  const refreshingRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refresh = async () => {
    if (!status || !canRefresh || refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    await refreshProviders({
      environmentId,
      input: { instanceId: status.instanceId, refreshModels: true },
    });
    refreshingRef.current = false;
    setIsRefreshing(false);
  };

  if (!status || getProviderStatusBannerKey(status) === null) {
    return null;
  }

  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const isUnauthenticated = status.status === "error" && status.auth.status === "unauthenticated";
  const incompatible = getIncompatibleVersion(status);
  const title = isUnauthenticated
    ? gt("{provider} is unauthenticated", { provider: providerName })
    : incompatible
      ? incompatible.status === "broken"
        ? gt("{provider} {version} is known to be broken", {
            provider: providerName,
            version: status.version ?? "",
          })
        : gt("{provider} {version} is unsupported", {
            provider: providerName,
            version: status.version ?? "",
          })
      : gt("{provider} provider status", { provider: providerName });
  const message = incompatible?.message ?? getProviderStatusMessage(status, messages);
  const isWarning =
    incompatible?.status !== "broken" && (status.status === "warning" || incompatible !== null);

  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[calc(100%-2rem)] pt-3">
      <Alert
        variant={isWarning ? "warning" : "error"}
        role={incompatible && incompatible.status !== "broken" ? "status" : "alert"}
        surface="glass"
        controlAlignment="first-line"
      >
        <InfoIcon />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>
          <div className="flex flex-col gap-2">
            <Tooltip>
              <TooltipTrigger render={<div className="line-clamp-3" />}>{message}</TooltipTrigger>
              <TooltipPopup side="top" className="whitespace-pre-wrap">
                {message}
              </TooltipPopup>
            </Tooltip>
            <div className="flex flex-wrap items-center justify-end gap-3">
              {onOpenProviderSetup && hasProviderSetup(status) ? (
                <InlineButton onClick={() => onOpenProviderSetup(status.instanceId)}>
                  <T>Open provider setup</T>
                </InlineButton>
              ) : null}
              <Button
                aria-label={gt("Refresh {provider} provider status", { provider: providerName })}
                disabled={!canRefresh || isRefreshing}
                onClick={() => void refresh()}
                size="xs"
                variant="outline"
              >
                <RefreshIcon />
                {isRefreshing ? gt("Refreshing...") : gt("Refresh")}
              </Button>
            </div>
          </div>
        </AlertDescription>
        <AlertAction>
          <Button
            aria-label={
              status.status === "error"
                ? gt("Dismiss {provider} provider error", { provider: providerName })
                : status.status === "warning"
                  ? gt("Dismiss {provider} provider warning", { provider: providerName })
                  : status.status === "ready"
                    ? gt("Dismiss {provider} provider ready", { provider: providerName })
                    : gt("Dismiss {provider} provider disabled", { provider: providerName })
            }
            onClick={onDismiss}
            size="icon-xs"
            variant="ghost-muted"
          >
            <XIcon />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
});
