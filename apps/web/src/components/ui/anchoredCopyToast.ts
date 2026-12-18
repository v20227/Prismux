import type { RefObject } from "react";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { toastManager } from "./toast";

export const ANCHORED_COPY_TOAST_TIMEOUT_MS = 1200;

export function showAnchoredCopyErrorToast(
  _ref: RefObject<HTMLButtonElement | null>,
  error: Error,
) {
  toastManager.add({
    type: "error",
    title: m(msg("Failed to copy")),
    description: error.message,
  });
}
