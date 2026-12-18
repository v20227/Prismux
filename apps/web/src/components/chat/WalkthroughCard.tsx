import { useGT } from "gt-react";
import { BookOpenIcon } from "lucide-react";
import { memo, type KeyboardEvent } from "react";

import { extractArtifactCardSummary } from "../../proposedPlan";

export const WalkthroughCard = memo(function WalkthroughCard({
  markdown,
  onOpenInSidebar,
}: {
  readonly markdown: string;
  readonly onOpenInSidebar?: (() => void) | undefined;
}) {
  const gt = useGT();
  const summary = extractArtifactCardSummary(
    markdown,
    gt("Click to review the complete change walkthrough in the sidebar."),
    200,
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpenInSidebar?.();
    }
  };

  return (
    <div
      role={onOpenInSidebar ? "button" : undefined}
      tabIndex={onOpenInSidebar ? 0 : undefined}
      data-walkthrough-card=""
      data-interactive={onOpenInSidebar ? "true" : undefined}
      onClick={onOpenInSidebar}
      onKeyDown={onOpenInSidebar ? handleKeyDown : undefined}
      className="pmx-artifact-card w-full cursor-pointer rounded-2xl px-4 py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
        <BookOpenIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-foreground/80"
          strokeWidth={1.85}
        />
        <span data-thread-find-text="true" className="truncate">
          {gt("Walkthrough")}
        </span>
      </div>
      <p
        data-thread-find-text="true"
        className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-secondary-label"
      >
        {summary}
      </p>
    </div>
  );
});
