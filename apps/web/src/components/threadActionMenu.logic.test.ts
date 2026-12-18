import { describe, expect, it } from "vite-plus/test";

import { buildThreadActionMenuItems, type ThreadActionMenuState } from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isRegeneratingTitle: false,
  isRunning: false,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    pinning: true,
    titleRegeneration: true,
  },
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
      });
      const expected = reversed
        ? ["unpin", "unsettle", "rename", "regenerate-title", "auto-settle", "archive", "delete"]
        : ["pin", "settle", "rename", "regenerate-title", "auto-settle", "archive", "delete"];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
    },
  );

  it("disables archive and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
  });

  it("disables only rename where no inline title editor exists", () => {
    const items = buildThreadActionMenuItems({ ...baseState, canRename: false });
    expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(["rename"]);
  });

  it("hides forbidden lifecycle, rename, archive, and delete actions for Chief Secretary threads", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      canFind: true,
      branch: "main",
      canTurnIntoProject: true,
      isChiefProtected: true,
    });
    const ids = items.map((item) => item.id);
    expect(ids).toEqual(["find", "mark-unread", "copy"]);
    for (const forbidden of [
      "pin",
      "unpin",
      "settle",
      "unsettle",
      "auto-settle",
      "snooze",
      "unsnooze",
      "rename",
      "regenerate-title",
      "turn-into-project",
      "project-settings",
      "archive",
      "delete",
      "new-thread-on-branch",
    ]) {
      expect(ids).not.toContain(forbidden);
    }
  });
});
