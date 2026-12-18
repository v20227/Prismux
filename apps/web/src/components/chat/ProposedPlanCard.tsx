import { useGT } from "gt-react";
import { FileTextIcon } from "lucide-react";
import { memo, type KeyboardEvent, type MouseEvent } from "react";
import type { EnvironmentId, PlanId, ScopedThreadRef } from "@prismux/core-contracts";

import { isMacPlatform } from "../../lib/utils";
import { extractArtifactCardSummary } from "../../proposedPlan";
import { Spinner } from "../ui/spinner";

export const ProposedPlanCard = memo(function ProposedPlanCard({
  planId,
  planMarkdown,
  isImplemented = false,
  isExecuting = false,
  isWorking = false,
  canExecute = true,
  onExecutePlan,
  onOpenInSidebar,
}: {
  planId?: PlanId | undefined;
  planMarkdown: string;
  environmentId?: EnvironmentId | undefined;
  threadRef?: ScopedThreadRef | undefined;
  cwd?: string | undefined;
  workspaceRoot?: string | undefined;
  findActive?: boolean;
  isImplemented?: boolean;
  isExecuting?: boolean;
  isWorking?: boolean;
  canExecute?: boolean;
  onExecutePlan?: (() => void | Promise<void>) | undefined;
  onOpenInSidebar?: (() => void) | undefined;
}) {
  const gt = useGT();
  const summary = extractArtifactCardSummary(
    planMarkdown,
    gt("Click to review the complete implementation plan in the sidebar."),
  );
  const shortcutLabel = isMacPlatform(typeof navigator !== "undefined" ? navigator.platform : "")
    ? "⌘↵"
    : "Ctrl+↵";
  const showProceedButton = !isImplemented && Boolean(onExecutePlan);

  const handleCardClick = () => {
    onOpenInSidebar?.();
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpenInSidebar?.();
    }
  };

  const handleProceedClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    void onExecutePlan?.();
  };

  return (
    <div
      role={onOpenInSidebar ? "button" : undefined}
      tabIndex={onOpenInSidebar ? 0 : undefined}
      data-proposed-plan-card=""
      data-plan-id={planId ?? undefined}
      data-plan-implemented={isImplemented ? "1" : "0"}
      data-interactive={onOpenInSidebar ? "true" : undefined}
      onClick={onOpenInSidebar ? handleCardClick : undefined}
      onKeyDown={onOpenInSidebar ? handleCardKeyDown : undefined}
      className="pmx-artifact-card group/plan-card w-full cursor-pointer rounded-2xl px-4 py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center gap-2 text-sm font-semibold tracking-tight text-foreground">
        <FileTextIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-foreground/80"
          strokeWidth={1.85}
        />
        <span data-thread-find-text="true" className="truncate">
          {gt("Implementation Plan")}
        </span>
      </div>

      <p
        data-thread-find-text="true"
        className="mt-1.5 line-clamp-3 text-xs leading-relaxed text-secondary-label"
      >
        {summary}
      </p>

      {showProceedButton ? (
        <div className="mt-3 flex items-center">
          <button
            type="button"
            data-plan-execute-button=""
            disabled={!canExecute || isWorking || isExecuting}
            onClick={handleProceedClick}
            className="pmx-plan-cta-pill inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold leading-none disabled:cursor-not-allowed disabled:opacity-55"
          >
            {isExecuting ? (
              <>
                <Spinner className="size-3.5" />
                <span>{gt("Proceeding…")}</span>
              </>
            ) : (
              <>
                <span>{gt("Proceed")}</span>
                <span className="font-mono text-2xs font-medium opacity-80">{shortcutLabel}</span>
              </>
            )}
          </button>
        </div>
      ) : null}
    </div>
  );
});
