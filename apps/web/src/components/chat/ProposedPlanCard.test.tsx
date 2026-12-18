import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  extractArtifactCardSummary,
  extractWalkthroughMarkdownFromText,
  isPlanExecutionPromptText,
  sanitizeAssistantMessageForProposedPlanDisplay,
} from "../../proposedPlan";
import { ProposedPlanCard } from "./ProposedPlanCard";
import { WalkthroughCard } from "./WalkthroughCard";

vi.mock("gt-react", () => ({
  useGT: () => (text: string, vars?: Record<string, unknown>) =>
    vars ? text.replace(/\{(\w+)\}/g, (_, key: string) => String(vars[key] ?? "")) : text,
  T: ({ children }: { children?: unknown }) => children ?? null,
}));

describe("ProposedPlanCard & WalkthroughCard (1:1 AGY Desktop tri-mode)", () => {
  it("renders entire ProposedPlanCard as a clickable button without a separate sidebar button and toggles Proceed pill by isImplemented", () => {
    const planMarkdown = `# Prismux v1.0.3-beta.2 Plan\n\nSummary paragraph explaining the tri-mode implementation plan card and artifact storage.\n\n1. Step one\n2. Step two`;

    const pendingHtml = renderToStaticMarkup(
      <ProposedPlanCard
        planMarkdown={planMarkdown}
        isExecuting={false}
        isImplemented={false}
        canExecute={true}
        onExecutePlan={vi.fn()}
        onOpenInSidebar={vi.fn()}
      />,
    );

    expect(pendingHtml).toContain("pmx-artifact-card");
    expect(pendingHtml).toContain("Implementation Plan");
    expect(pendingHtml).toContain("Summary paragraph explaining the tri-mode implementation plan");
    expect(pendingHtml).toContain("Proceed");
    expect(pendingHtml).toContain("pmx-plan-cta-pill");
    // Must NOT render a separate "Open in sidebar" button — the card itself opens the sidebar
    expect(pendingHtml).not.toContain("Open in sidebar");
    expect(pendingHtml).not.toContain("在侧边栏打开");

    const implementedHtml = renderToStaticMarkup(
      <ProposedPlanCard
        planMarkdown={planMarkdown}
        isExecuting={false}
        isImplemented={true}
        canExecute={false}
        onExecutePlan={vi.fn()}
        onOpenInSidebar={vi.fn()}
      />,
    );

    expect(implementedHtml).toContain("Implementation Plan");
    expect(implementedHtml).not.toContain("pmx-plan-cta-pill");
    expect(implementedHtml).not.toContain("Proceed");
  });

  it("renders WalkthroughCard as a clickable tri-mode summary card", () => {
    const html = renderToStaticMarkup(
      <WalkthroughCard
        markdown={`# Change Walkthrough\n\nAll 7 modules verified and passing with zero regressions.`}
        onOpenInSidebar={vi.fn()}
      />,
    );

    expect(html).toContain("pmx-artifact-card");
    expect(html).toContain("Walkthrough");
    expect(html).toContain("All 7 modules verified and passing with zero regressions.");
  });

  it("strips raw <proposed_plan> and <walkthrough> tags from assistant display text and extracts clean summaries", () => {
    const dshOutput = `Intro text\n<proposed_plan>\n# Demo Plan\n\n1. Step A\n2. Step B\n</proposed_plan>\nClosing note`;
    const cleaned = sanitizeAssistantMessageForProposedPlanDisplay(dshOutput, {
      hasProposedPlanCard: true,
      streaming: false,
    });
    expect(cleaned).not.toContain("<proposed_plan>");
    expect(cleaned).not.toContain("</proposed_plan>");
    expect(cleaned).toContain("Intro text");
    expect(cleaned).toContain("Closing note");

    const withWalkthrough = `Done!\n<walkthrough>\n# Verification Report\n\nAll tests passed.\n</walkthrough>`;
    const extracted = extractWalkthroughMarkdownFromText(withWalkthrough);
    expect(extracted).toContain("# Verification Report");
    expect(extractArtifactCardSummary(extracted!)).toContain("All tests passed.");

    expect(isPlanExecutionPromptText("PLEASE IMPLEMENT THIS PLAN:\n# Demo Plan\n1. Step A")).toBe(
      true,
    );
    expect(isPlanExecutionPromptText("Hello regular chat message")).toBe(false);
  });
});
