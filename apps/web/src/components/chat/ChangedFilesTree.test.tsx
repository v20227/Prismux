import { RunId } from "@prismux/core-contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { ChangedFilesCard, resolveChangedFilesCardCollapsed } from "./ChangedFilesTree";

vi.mock("gt-react", () => ({
  useGT: () => (text: string, vars?: Record<string, unknown>) =>
    vars ? text.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? "")) : text,
  T: ({ children }: { children?: unknown }) => children ?? null,
}));

vi.mock("@legendapp/list/react", () => ({
  useSyncLayout: () => () => undefined,
}));

describe("ChangedFilesCard single-line collapse & next-turn auto-collapse", () => {
  it("expands the latest turn by default and auto-collapses when a newer turn begins", () => {
    // Latest turn starts expanded
    expect(resolveChangedFilesCardCollapsed({ isLatestRun: true, manualToggle: null })).toBe(false);

    // User manually collapses latest turn -> stays collapsed while still latest
    expect(
      resolveChangedFilesCardCollapsed({
        isLatestRun: true,
        manualToggle: { isLatestRun: true, collapsed: true },
      }),
    ).toBe(true);

    // Next turn begins (`isLatestRun` transitions true -> false) -> automatically collapses
    expect(
      resolveChangedFilesCardCollapsed({
        isLatestRun: false,
        manualToggle: { isLatestRun: true, collapsed: false },
      }),
    ).toBe(true);
    expect(resolveChangedFilesCardCollapsed({ isLatestRun: false, manualToggle: null })).toBe(true);

    // User manually re-expands an older collapsed turn -> stays expanded until toggled again
    expect(
      resolveChangedFilesCardCollapsed({
        isLatestRun: false,
        manualToggle: { isLatestRun: false, collapsed: false },
      }),
    ).toBe(false);
  });

  it("renders a single-line summary bar when cardCollapsed is true and full tree when false", () => {
    const files = [
      { path: "src/index.ts", kind: "modified", additions: 12, deletions: 3 },
      { path: "README.md", kind: "modified", additions: 4, deletions: 1 },
    ];
    const totals = { count: 2, additions: 16, deletions: 4 };

    const collapsedHtml = renderToStaticMarkup(
      <ChangedFilesCard
        runId={RunId.make("run-1")}
        files={files}
        totals={totals}
        allDirectoriesExpanded={false}
        cardCollapsed={true}
        resolvedTheme="dark"
        onToggleCardCollapsed={vi.fn()}
        onToggleAllDirectories={vi.fn()}
        onOpenTurnDiff={vi.fn()}
      />,
    );

    expect(collapsedHtml).toContain('data-changed-files-state="collapsed"');
    expect(collapsedHtml).toContain('data-changed-files-toggle-card="true"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Review");
    expect(collapsedHtml).not.toContain("README.md");
    expect(collapsedHtml).not.toContain("Collapse all folders");

    const expandedHtml = renderToStaticMarkup(
      <ChangedFilesCard
        runId={RunId.make("run-1")}
        files={files}
        totals={totals}
        allDirectoriesExpanded={false}
        cardCollapsed={false}
        resolvedTheme="dark"
        onToggleCardCollapsed={vi.fn()}
        onToggleAllDirectories={vi.fn()}
        onOpenTurnDiff={vi.fn()}
      />,
    );

    expect(expandedHtml).toContain('data-changed-files-state="tree"');
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain("README.md");
  });
});
