import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { Undo2Icon } from "lucide-react";
import { memo, useEffect, useRef } from "react";

import { Button } from "../components/ui/button";
import { Kbd } from "../components/ui/kbd";
import { toastManager } from "../components/ui/toast";
import {
  THREAD_UNDO_NOTICE_TTL_MS,
  threadUndoLabel,
  threadUndoNoticeSummary,
  useThreadUndoNotice,
  type ThreadUndoNotice,
} from "../hooks/showThreadUndoNotice";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";

export interface ThreadUndoToastCardProps {
  readonly notice: Pick<ThreadUndoNotice, "action" | "count" | "revision">;
  readonly summary: string;
  readonly undoHint: string;
  readonly undoButtonLabel: string;
  readonly shortcutLabel: string | null;
  readonly onUndo: () => void;
}

/**
 * Pure undo card body rendered inside the unified bottom-right ToastProvider.
 * Exported directly so unit/SSR tests can verify copy, structure, and accessibility cleanly.
 */
export const ThreadUndoToastCard = memo(function ThreadUndoToastCard({
  notice,
  summary,
  undoHint,
  undoButtonLabel,
  shortcutLabel,
  onUndo,
}: ThreadUndoToastCardProps) {
  return (
    <div
      data-testid="prismux-thread-undo-toast"
      data-undo-action={notice.action}
      data-undo-count={String(notice.count)}
      className="min-w-0 flex-1"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary ring-1 ring-primary/25"
        >
          <Undo2Icon className="size-3.5" />
        </span>

        <div className="min-w-0 flex-1 space-y-0.5 pr-5">
          <div className="truncate text-sm font-semibold tracking-tight text-foreground">
            {summary}
          </div>
          <p className="truncate text-xs leading-relaxed text-muted-foreground">{undoHint}</p>
        </div>
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/50 pt-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          {shortcutLabel ? <Kbd>{shortcutLabel}</Kbd> : null}
        </div>
        <Button type="button" size="xs" data-testid="prismux-thread-undo-action" onClick={onUndo}>
          <Undo2Icon className="size-3" aria-hidden="true" />
          <span>{undoButtonLabel}</span>
        </Button>
      </div>
    </div>
  );
});

/**
 * Headless bridge mounted once in `__root.tsx` that projects live `useThreadUndoNotice`
 * entries into the single unified bottom-right `toastManager` notification stack.
 */
export const ThreadUndoToast = memo(function ThreadUndoToast() {
  const notices = useThreadUndoNotice((state) => state.notices);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const messages = useMessages();
  const gt = useGT();
  const shortcutLabel = shortcutLabelForCommand(keybindings, "thread.undo");
  const undoHint = threadUndoLabel(keybindings, messages);
  const undoButtonLabel = gt("Undo");
  const activeToastIdsRef = useRef(
    new Map<string, { readonly toastId: string; readonly revision: number }>(),
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- syncs undo store notices into the unified bottom-right toastManager queue
  useEffect(() => {
    const activeMap = activeToastIdsRef.current;
    const liveIds = new Set(notices.map((notice) => notice.id));

    for (const [noticeId, tracked] of activeMap.entries()) {
      if (!liveIds.has(noticeId)) {
        toastManager.close(tracked.toastId);
        activeMap.delete(noticeId);
      }
    }

    for (const notice of notices) {
      const summary = threadUndoNoticeSummary(notice, messages);
      const tracked = activeMap.get(notice.id);
      const customContent = (
        <ThreadUndoToastCard
          notice={notice}
          onUndo={() => {
            const current = activeMap.get(notice.id);
            if (current) {
              activeMap.delete(notice.id);
              toastManager.close(current.toastId);
            }
            void notice.undo();
          }}
          shortcutLabel={shortcutLabel}
          summary={summary}
          undoButtonLabel={undoButtonLabel}
          undoHint={undoHint}
        />
      );
      const toastPayload = {
        type: "info" as const,
        title: summary,
        timeout: THREAD_UNDO_NOTICE_TTL_MS,
        data: {
          category: "undo" as const,
          dedupeKey: notice.id,
          toastDomId: notice.id,
          hideCopyButton: true,
          customContent,
          onClose: () => {
            activeMap.delete(notice.id);
            notice.dismiss();
          },
          onAutoDismiss: () => {
            const current = activeMap.get(notice.id);
            if (current) {
              activeMap.delete(notice.id);
              toastManager.close(current.toastId);
            }
            notice.dismiss();
          },
        },
      };

      if (tracked) {
        if (tracked.revision !== notice.revision) {
          toastManager.update(tracked.toastId, toastPayload);
          activeMap.set(notice.id, { toastId: tracked.toastId, revision: notice.revision });
        }
      } else {
        const toastId = toastManager.add(toastPayload);
        activeMap.set(notice.id, { toastId, revision: notice.revision });
      }
    }
  }, [messages, notices, shortcutLabel, undoButtonLabel, undoHint]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- closes any lingering undo toasts on unmount
  useEffect(() => {
    const activeMap = activeToastIdsRef.current;
    return () => {
      for (const tracked of activeMap.values()) {
        toastManager.close(tracked.toastId);
      }
      activeMap.clear();
    };
  }, []);

  return null;
});
