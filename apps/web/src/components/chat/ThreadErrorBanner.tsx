import type { OrchestrationV2ProviderFailureClass, ScopedThreadRef } from "@prismux/core-contracts";
import {
  CHATGPT_USAGE_LIMIT_CODE,
  CHATGPT_WORKSPACE_ADMIN_REQUEST,
  CHATGPT_WORKSPACE_USAGE_LIMIT_CODE,
} from "@prismux/core-shared/usageLimits";
import { msg, T, useGT } from "gt-react";
import { memo } from "react";
import { m } from "../../i18n/messages";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { CircleAlertIcon, CopyIcon, XIcon } from "lucide-react";
import { OpenAI } from "../Icons";
import { ChatGptUsageButton } from "../settings/ChatGptUsageButton";
import { LocalizedErrorCard } from "../../prismux/LocalizedErrorCard";
import { TOAST_DEFAULT_TTL_MS } from "../ui/toastLifecycle";

export function copyAdminRequest() {
  void writeTextToClipboard(CHATGPT_WORKSPACE_ADMIN_REQUEST, {
    target: "admin request",
    unavailableMessage: msg("Clipboard API is unavailable while copying admin request."),
    failureMessage: msg("Failed to copy admin request to the clipboard."),
  }).then(
    () =>
      toastManager.add({
        type: "success",
        title: m(msg("Request copied")),
        description: m(msg("Send it to your workspace admin.")),
      }),
    () => toastManager.add({ type: "error", title: m(msg("Could not copy the request")) }),
  );
}

export function getThreadErrorBannerMessage(error: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(error);
  } catch {
    return error;
  }
  if (typeof payload !== "object" || payload === null || !("error" in payload)) {
    return error;
  }
  const nestedError = payload.error;
  if (typeof nestedError !== "object" || nestedError === null || !("message" in nestedError)) {
    return error;
  }
  return typeof nestedError.message === "string" && nestedError.message.trim().length > 0
    ? nestedError.message
    : error;
}

export function getThreadErrorBannerKey(
  threadKey: string,
  error: string | null,
  source: string | null = null,
): string | null {
  return error === null ? null : `${threadKey}\u0000${source ?? ""}\u0000${error}`;
}

export function shouldShowThreadErrorBanner(
  threadKey: string,
  error: string | null,
  isDismissed: boolean,
): boolean {
  return getThreadErrorBannerKey(threadKey, error) !== null && !isDismissed;
}

export const DISMISSED_THREAD_ERROR_BANNERS_STORAGE_KEY = "prismux.dismissedThreadErrorBanners.v1";
const MAX_PERSISTED_DISMISSED_THREAD_ERROR_BANNERS = 200;

function readDismissalStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    const storage = globalThis.localStorage;
    return storage && typeof storage.getItem === "function" && typeof storage.setItem === "function"
      ? storage
      : null;
  } catch {
    return null;
  }
}

function readPersistedDismissedKeys(): string[] {
  const storage = readDismissalStorage();
  if (storage === null) return [];
  try {
    const raw = storage.getItem(DISMISSED_THREAD_ERROR_BANNERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      if (typeof entry !== "string" || seen.has(entry)) continue;
      seen.add(entry);
      unique.push(entry);
    }
    return unique.slice(-MAX_PERSISTED_DISMISSED_THREAD_ERROR_BANNERS);
  } catch {
    return [];
  }
}

function writePersistedDismissedKeys(keys: ReadonlyArray<string>): void {
  const storage = readDismissalStorage();
  if (storage === null) return;
  try {
    storage.setItem(
      DISMISSED_THREAD_ERROR_BANNERS_STORAGE_KEY,
      JSON.stringify(keys.slice(-MAX_PERSISTED_DISMISSED_THREAD_ERROR_BANNERS)),
    );
  } catch {
    // Ignore storage quota or restricted-environment errors; in-memory dismissal still applies.
  }
}

const sessionDismissedThreadErrorBannerKeys = new Set<string>(readPersistedDismissedKeys());

export function dismissThreadErrorBannerForSession(bannerKey: string | null): void {
  if (bannerKey === null) return;
  sessionDismissedThreadErrorBannerKeys.delete(bannerKey);
  sessionDismissedThreadErrorBannerKeys.add(bannerKey);
  while (
    sessionDismissedThreadErrorBannerKeys.size > MAX_PERSISTED_DISMISSED_THREAD_ERROR_BANNERS
  ) {
    const oldest = sessionDismissedThreadErrorBannerKeys.values().next().value;
    if (oldest === undefined) break;
    sessionDismissedThreadErrorBannerKeys.delete(oldest);
  }
  const merged = readPersistedDismissedKeys().filter((entry) => entry !== bannerKey);
  merged.push(bannerKey);
  writePersistedDismissedKeys(merged);
}

export function isThreadErrorBannerDismissedForSession(bannerKey: string | null): boolean {
  if (bannerKey === null) return false;
  if (sessionDismissedThreadErrorBannerKeys.has(bannerKey)) return true;
  const persisted = readPersistedDismissedKeys();
  if (!persisted.includes(bannerKey)) return false;
  sessionDismissedThreadErrorBannerKeys.add(bannerKey);
  return true;
}

export const ThreadErrorBanner = memo(function ThreadErrorBanner({
  error,
  onDismiss,
  errorClass,
  errorCode,
  providerName,
}: {
  error: string | null;
  errorClass?: OrchestrationV2ProviderFailureClass | null;
  errorCode?: string | null;
  providerName?: string | null;
  onDismiss?: () => void;
}) {
  const gt = useGT();
  if (!error) return null;
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const variant = errorClass === "usage_limit" || chatGptLimit ? "warning" : "error";
  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[min(48rem,calc(100%-2rem))] pt-3">
      <Alert variant={variant} surface="glass" controlAlignment="first-line" data-variant={variant}>
        {chatGptLimit ? (
          <OpenAI className="size-4 text-foreground!" aria-hidden="true" />
        ) : (
          <CircleAlertIcon />
        )}
        <AlertDescription>
          {chatGptLimit ? (
            <div className="space-y-1">
              <p className="font-medium">
                <T>ChatGPT usage limit reached</T>
              </p>
              {workspaceLimit ? (
                <p>
                  {gt(
                    "You've reached your workspace's limit for using your ChatGPT plan in other apps. Copy a request to ask your workspace admin for increased usage limits.",
                  )}
                </p>
              ) : null}
            </div>
          ) : (
            <LocalizedErrorCard
              error={error}
              errorClass={errorClass}
              errorCode={errorCode}
              providerName={providerName}
              variant={variant}
            />
          )}
        </AlertDescription>
        {(chatGptLimit || onDismiss) && (
          <AlertAction>
            {workspaceLimit ? (
              <Button variant="default" size="sm" onClick={copyAdminRequest}>
                <T>Copy request for admin</T>
              </Button>
            ) : chatGptLimit ? (
              <ChatGptUsageButton variant="default" size="sm" />
            ) : null}
            {onDismiss ? (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt("Dismiss error")}
                onClick={onDismiss}
              >
                <XIcon />
              </Button>
            ) : null}
          </AlertAction>
        )}
      </Alert>
    </div>
  );
});

function ThreadErrorToastBody({
  error,
  errorClass,
  errorCode,
  providerName,
}: {
  readonly error: string;
  readonly errorClass?: OrchestrationV2ProviderFailureClass | null | undefined;
  readonly errorCode?: string | null | undefined;
  readonly providerName?: string | null | undefined;
}) {
  const gt = useGT();
  const workspaceLimit = errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const variant = errorClass === "usage_limit" || chatGptLimit ? "warning" : "error";

  const handleCopyError = () => {
    void writeTextToClipboard(error, {
      target: "error-message",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-message."),
      failureMessage: msg("Failed to copy error-message to the clipboard."),
    }).catch(() => undefined);
  };

  return (
    <div className="min-w-0 flex-1 pr-5">
      <div className="flex items-start gap-2">
        <span
          aria-hidden="true"
          className={
            variant === "warning"
              ? "mt-0.5 shrink-0 text-warning"
              : "mt-0.5 shrink-0 text-destructive"
          }
        >
          {chatGptLimit ? (
            <OpenAI className="size-4 text-foreground" />
          ) : (
            <CircleAlertIcon className="size-4" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          {chatGptLimit ? (
            <div className="space-y-1 text-xs">
              <p className="font-medium text-foreground">
                <T>ChatGPT usage limit reached</T>
              </p>
              {workspaceLimit ? (
                <p className="text-muted-foreground">
                  {gt(
                    "You've reached your workspace's limit for using your ChatGPT plan in other apps. Copy a request to ask your workspace admin for increased usage limits.",
                  )}
                </p>
              ) : null}
            </div>
          ) : (
            <LocalizedErrorCard
              error={error}
              errorClass={errorClass}
              errorCode={errorCode}
              providerName={providerName}
              variant={variant}
            />
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        {workspaceLimit ? (
          <Button variant="default" size="xs" onClick={copyAdminRequest}>
            <T>Copy request for admin</T>
          </Button>
        ) : chatGptLimit ? (
          <ChatGptUsageButton variant="default" size="xs" />
        ) : (
          <Button variant="ghost-muted" size="xs" onClick={handleCopyError}>
            <CopyIcon className="size-3" />
            <span>{gt("Copy error")}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Surfaces a transient thread runtime error through the unified bottom-right
 * notification center (8s auto-dismiss, paused on hover/focus/details expand).
 */
export function pushThreadErrorToast(input: {
  readonly bannerKey: string;
  readonly error: string;
  readonly errorClass?: OrchestrationV2ProviderFailureClass | null;
  readonly errorCode?: string | null;
  readonly providerName?: string | null;
  readonly threadRef?: ScopedThreadRef | null;
  readonly onDismiss: () => void;
}): string {
  const workspaceLimit = input.errorCode === CHATGPT_WORKSPACE_USAGE_LIMIT_CODE;
  const chatGptLimit = workspaceLimit || input.errorCode === CHATGPT_USAGE_LIMIT_CODE;
  const isWarning = input.errorClass === "usage_limit" || chatGptLimit;
  return toastManager.add({
    type: isWarning ? "warning" : "error",
    title: m(msg("Thread error")),
    description: getThreadErrorBannerMessage(input.error),
    timeout: TOAST_DEFAULT_TTL_MS.error,
    data: {
      category: isWarning ? "warning" : "error",
      dedupeKey: `thread-error:${input.bannerKey}`,
      threadRef: input.threadRef ?? null,
      hideCopyButton: true,
      customContent: (
        <ThreadErrorToastBody
          error={input.error}
          errorClass={input.errorClass}
          errorCode={input.errorCode}
          providerName={input.providerName}
        />
      ),
      onClose: input.onDismiss,
    },
  });
}
