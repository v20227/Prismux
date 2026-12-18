import { thrownErrorMessage } from "@prismux/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@prismux/client-runtime/state/runtime";
import { msg } from "gt-react";
import { create } from "zustand";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { m, type MessageResolver } from "../i18n/messages";
import { shortcutLabelForCommand } from "../keybindings";
import { announce, cancelAnnouncement } from "../lib/announce";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../state/server";
import * as ThreadUndo from "@prismux/client-runtime/state/thread-undo";

export const THREAD_UNDO_NOTICE_TTL_MS = 6_000;

export type ThreadUndoNoticeAction = "Settled" | "Snoozed" | "Unpinned" | "Archived" | "Discarded";

type UndoOptions = {
  action: ThreadUndoNoticeAction;
  undo: () => Promise<AtomCommandResult<unknown, unknown>>;
  failureTitle: string;
  claim: ReturnType<typeof ThreadUndo.begin>;
  commit?: () => void;
};

export type ThreadUndoNotice = {
  id: string;
  action: ThreadUndoNoticeAction;
  count: number;
  revision: number;
  createdAt: number;
  expiresAt: number;
  remainingMs: number;
  paused: boolean;
  undo: () => Promise<void>;
  dismiss: () => void;
};

export const useThreadUndoNotice = create<{
  notice: ThreadUndoNotice | null;
  notices: readonly ThreadUndoNotice[];
}>(() => ({
  notice: null,
  notices: [],
}));

const SUMMARY = {
  Settled: msg("Settled {count, plural, one {{count} thread} other {{count} threads}}"),
  Snoozed: msg("Snoozed {count, plural, one {{count} thread} other {{count} threads}}"),
  Unpinned: msg("Unpinned {count, plural, one {{count} thread} other {{count} threads}}"),
  Archived: msg("Archived {count, plural, one {{count} thread} other {{count} threads}}"),
  Discarded: msg("Discarded {count, plural, one {{count} draft} other {{count} drafts}}"),
} satisfies Record<ThreadUndoNoticeAction, string>;

const UNDONE = {
  Settled: msg("Undid settle of {count, plural, one {{count} thread} other {{count} threads}}"),
  Snoozed: msg("Undid snooze of {count, plural, one {{count} thread} other {{count} threads}}"),
  Unpinned: msg("Undid unpin of {count, plural, one {{count} thread} other {{count} threads}}"),
  Archived: msg("Undid archive of {count, plural, one {{count} thread} other {{count} threads}}"),
  Discarded: msg("Undid discard of {count, plural, one {{count} draft} other {{count} drafts}}"),
} satisfies Record<ThreadUndoNoticeAction, string>;

export function threadUndoNoticeSummary(
  notice: Pick<ThreadUndoNotice, "action" | "count">,
  resolve: MessageResolver = m,
): string {
  return resolve(SUMMARY[notice.action], { count: notice.count });
}

/** Components pass `useMessages()` so the label follows a language switch. */
export function threadUndoLabel(
  keybindings: Parameters<typeof shortcutLabelForCommand>[0],
  resolve: MessageResolver = m,
) {
  const shortcut = shortcutLabelForCommand(keybindings, "thread.undo");
  return shortcut ? resolve(msg("{shortcut} to undo", { shortcut })) : resolve(msg("Undo"));
}

let announcedSummary: string | null = null;

// A live region that mounts already filled is skipped by screen readers, and settling
// usually moves focus to the next thread at the same moment, so the notice is announced
// separately from the alert that shows it.
function setNotices(notices: readonly ThreadUndoNotice[]) {
  const latest = notices[0] ?? null;
  useThreadUndoNotice.setState({ notice: latest, notices });
  const summary = latest ? threadUndoNoticeSummary(latest) : null;
  if (summary === announcedSummary) return;
  announcedSummary = summary;
  if (summary) {
    const label = threadUndoLabel(appAtomRegistry.get(primaryServerKeybindingsAtom));
    announce(m(msg("{summary}, {label}", { summary, label })), "thread-undo-notice");
  } else {
    cancelAnnouncement("thread-undo-notice");
  }
}

type StoredUndoEntry = UndoOptions & {
  readonly entryId: number;
  readonly recordedAt: number;
  readonly sortOrder: number;
  remainingMs: number;
  lastTickAt: number;
};

const SAME_BATCH_COALESCE_WINDOW_MS = 50;

let liveUndos: StoredUndoEntry[] = [];
let expiry: ReturnType<typeof setTimeout> | undefined;
let nextEntryId = 0;
let lastSortOrder = 0;
let expiryPauseCount = 0;
// A new notice owns mod+z even inside a text field, until the user presses
// another key or edits text. After that, mod+z is the field's own undo again.
let shortcutClaimed = false;

function advanceRemainingTimes(now: number) {
  if (expiryPauseCount > 0) return;
  for (const entry of liveUndos) {
    const elapsed = Math.max(0, now - entry.lastTickAt);
    entry.remainingMs = Math.max(0, entry.remainingMs - elapsed);
    entry.lastTickAt = now;
  }
}

function scheduleNextExpiryTimer() {
  clearTimeout(expiry);
  expiry = undefined;
  if (liveUndos.length === 0 || expiryPauseCount > 0) return;

  const now = Date.now();
  advanceRemainingTimes(now);

  // Immediately expire entries whose own individual timer reached 0.
  const expiredNow = liveUndos.filter((entry) => entry.remainingMs <= 0);
  if (expiredNow.length > 0) {
    liveUndos = liveUndos.filter((entry) => entry.remainingMs > 0);
    for (const { claim, commit } of expiredNow) {
      claim.finish();
      commit?.();
    }
    refreshNotice();
    if (liveUndos.length === 0) return;
  }

  let nextDelay = Infinity;
  for (const entry of liveUndos) {
    if (entry.remainingMs < nextDelay) {
      nextDelay = entry.remainingMs;
    }
  }
  if (!Number.isFinite(nextDelay)) return;

  expiry = setTimeout(
    () => {
      const firedAt = Date.now();
      advanceRemainingTimes(firedAt);
      const due = liveUndos.filter((entry) => entry.remainingMs <= 0);
      if (due.length > 0) {
        liveUndos = liveUndos.filter((entry) => entry.remainingMs > 0);
        for (const { claim, commit } of due) {
          claim.finish();
          commit?.();
        }
        refreshNotice();
      }
      scheduleNextExpiryTimer();
    },
    Math.max(1, nextDelay),
  );
}

/** 队列展开或鼠标悬停时暂停各卡独立倒计时（精确冻结剩余时间，不重置、不续命）。 */
export function pauseThreadUndoExpiry(): void {
  const wasRunning = expiryPauseCount === 0;
  if (wasRunning) {
    advanceRemainingTimes(Date.now());
  }
  expiryPauseCount += 1;
  clearTimeout(expiry);
  expiry = undefined;
  if (wasRunning && liveUndos.length > 0) {
    refreshNotice();
  }
}

export function resumeThreadUndoExpiry(): void {
  if (expiryPauseCount === 0) return;
  expiryPauseCount -= 1;
  if (expiryPauseCount === 0) {
    const now = Date.now();
    for (const entry of liveUndos) {
      entry.lastTickAt = now;
    }
    if (liveUndos.length > 0) {
      refreshNotice();
      scheduleNextExpiryTimer();
    }
  }
}

function refreshNotice() {
  const stale = liveUndos.filter(({ claim }) => !claim.isCurrent());
  liveUndos = liveUndos.filter((entry) => !stale.includes(entry));
  for (const entry of stale) entry.commit?.();
  if (liveUndos.length === 0) {
    clearTimeout(expiry);
    expiry = undefined;
    shortcutClaimed = false;
    setNotices([]);
    return;
  }

  // 仅合并同一批次（50ms 内触发的同类批量操作）；用户先后触发的多次操作各自独立成卡进入右下角叠卡队列。
  const groups: StoredUndoEntry[][] = [];
  for (let index = liveUndos.length - 1; index >= 0; index -= 1) {
    const entry = liveUndos[index]!;
    const currentGroup = groups.at(-1);
    const groupTail = currentGroup?.at(-1);
    if (
      currentGroup &&
      groupTail &&
      groupTail.action === entry.action &&
      Math.abs(groupTail.recordedAt - entry.recordedAt) <= SAME_BATCH_COALESCE_WINDOW_MS
    ) {
      currentGroup.push(entry);
    } else {
      groups.push([entry]);
    }
  }

  const now = Date.now();
  const isPaused = expiryPauseCount > 0;
  const notices: ThreadUndoNotice[] = groups.map((group) => {
    const head = group[0]!;
    const oldest = group.at(-1)!;
    const groupRemainingMs = isPaused
      ? head.remainingMs
      : Math.max(0, head.remainingMs - Math.max(0, now - head.lastTickAt));
    return {
      id: `undo:${oldest.entryId}`,
      action: head.action,
      count: group.length,
      // 稳定归属当前卡片自身：仅当本卡自身批量计数变化时才变，兄弟卡新增或队列展开绝不重置旧卡读条。
      revision: oldest.entryId * 1000 + group.length,
      createdAt: head.sortOrder,
      expiresAt: now + groupRemainingMs,
      remainingMs: groupRemainingMs,
      paused: isPaused,
      dismiss: () => {
        const dismissed = group.filter((entry) => liveUndos.includes(entry));
        liveUndos = liveUndos.filter((entry) => !group.includes(entry));
        for (const { claim, commit } of dismissed) {
          claim.finish();
          commit?.();
        }
        refreshNotice();
      },
      undo: async () => {
        const current = group.filter(
          (entry) => liveUndos.includes(entry) && entry.claim.isCurrent(),
        );
        liveUndos = liveUndos.filter((entry) => !group.includes(entry));
        // Claim before awaiting to prevent repeated actions restoring a group twice.
        for (const entry of current) entry.claim.finish();
        refreshNotice();
        let undone = 0;
        await Promise.all(
          current.map(async ({ undo, failureTitle }) => {
            const reportFailure = (error: unknown) => {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: failureTitle,
                  description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
                }),
              );
            };
            try {
              const result = await undo();
              if (result._tag === "Success") undone++;
              else if (!isAtomCommandInterrupted(result)) {
                reportFailure(squashAtomCommandFailure(result));
              }
            } catch (error) {
              reportFailure(error);
            }
          }),
        );
        // Failures already raise a toast, so only what was actually restored is spoken.
        if (undone > 0) {
          announce(m(UNDONE[head.action], { count: undone }));
        }
      },
    };
  });

  setNotices(notices);
}

ThreadUndo.subscribe(refreshNotice);

export function undoLatestThreadAction(): boolean {
  const notice = useThreadUndoNotice.getState().notice;
  if (!notice) return false;
  void notice.undo();
  return true;
}

/** Dismisses the floating undo toast early and commits pending deferred cleanup cleanly. */
export function dismissThreadUndoNotice(): void {
  clearTimeout(expiry);
  expiry = undefined;
  shortcutClaimed = false;
  const dismissed = liveUndos;
  liveUndos = [];
  for (const { claim, commit } of dismissed) {
    claim.finish();
    commit?.();
  }
  refreshNotice();
}

/** Whether mod+z should undo the notice's actions even while a text field is focused. */
export function threadUndoClaimsShortcut(): boolean {
  return shortcutClaimed && useThreadUndoNotice.getState().notice !== null;
}

/** Called on any other keypress or text edit; hands mod+z back to text fields. */
export function releaseThreadUndoShortcut() {
  shortcutClaimed = false;
}

/** Shows one compact confirmation for the currently undoable thread actions. */
export function showThreadUndoNotice(options: UndoOptions) {
  if (!options.claim.isCurrent()) return;
  const now = Date.now();
  advanceRemainingTimes(now);
  nextEntryId += 1;
  lastSortOrder = Math.max(now, lastSortOrder + 1);
  liveUndos.push({
    ...options,
    entryId: nextEntryId,
    recordedAt: now,
    sortOrder: lastSortOrder,
    remainingMs: THREAD_UNDO_NOTICE_TTL_MS,
    lastTickAt: now,
  });
  shortcutClaimed = true;
  refreshNotice();
  scheduleNextExpiryTimer();
}
