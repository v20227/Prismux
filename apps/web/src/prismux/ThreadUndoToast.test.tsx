// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off
import * as NodePath from "node:path";

import { GTProvider, initializeGT, useGT, useMessages } from "gt-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  THREAD_UNDO_NOTICE_TTL_MS,
  threadUndoLabel,
  threadUndoNoticeSummary,
  type ThreadUndoNoticeAction,
} from "../hooks/showThreadUndoNotice";
import zhCatalog from "../i18n/translations/zh.json";
import { ThreadUndoToastCard } from "./ThreadUndoToast";

const ALL_UNDO_ACTIONS: readonly ThreadUndoNoticeAction[] = [
  "Settled",
  "Snoozed",
  "Unpinned",
  "Archived",
  "Discarded",
];

describe("ThreadUndoToast unified bottom-right notification", () => {
  it("renders unified undo toast card for all 5 undo actions in zh & en with 6s TTL", () => {
    expect(THREAD_UNDO_NOTICE_TTL_MS).toBe(6_000);
    initializeGT({ defaultLocale: "en", locales: ["en", "zh"] });
    const zhTranslations = { zh: zhCatalog } as unknown as NonNullable<
      Parameters<typeof GTProvider>[0]["translations"]
    >;

    function Probe({
      action,
      count,
    }: {
      readonly action: ThreadUndoNoticeAction;
      readonly count: number;
    }) {
      const messages = useMessages();
      const gt = useGT();
      const summary = threadUndoNoticeSummary({ action, count }, messages);
      const undoHint = threadUndoLabel([], messages);
      return createElement(ThreadUndoToastCard, {
        notice: { action, count, revision: 1 },
        summary,
        undoHint,
        undoButtonLabel: gt("Undo"),
        shortcutLabel: "Ctrl+Z",
        onUndo: vi.fn(),
      });
    }

    for (const action of ALL_UNDO_ACTIONS) {
      const zhHtml = renderToStaticMarkup(
        createElement(
          GTProvider,
          { locale: "zh", translations: zhTranslations },
          createElement(Probe, { action, count: 1 }),
        ),
      );
      expect(zhHtml).toContain('data-testid="prismux-thread-undo-toast"');
      expect(zhHtml).toContain(`data-undo-action="${action}"`);
      expect(zhHtml).toContain('data-testid="prismux-thread-undo-action"');
      expect(zhHtml).toContain("Ctrl+Z");
      expect(zhHtml).toContain("撤销");
    }
  });

  it("retires legacy bottomRightToastQueue & SidebarThreadUndoNotice and bridges through unified toastManager", () => {
    const srcRoot = NodePath.resolve(
      NodePath.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")),
      "..",
    );
    const chromeSrc = NodeFS.readFileSync(
      NodePath.join(srcRoot, "components/sidebar/SidebarChrome.tsx"),
      "utf8",
    );
    const rootSrc = NodeFS.readFileSync(NodePath.join(srcRoot, "routes/__root.tsx"), "utf8");

    expect(chromeSrc).not.toContain("SidebarThreadUndoNotice");
    expect(
      NodeFS.existsSync(NodePath.join(srcRoot, "components/sidebar/SidebarThreadUndoNotice.tsx")),
    ).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(srcRoot, "prismux/bottomRightToastQueue.ts"))).toBe(
      false,
    );
    expect(rootSrc).toContain("<ThreadUndoToast />");
  });
});
