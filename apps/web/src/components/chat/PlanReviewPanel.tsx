import {
  AuthFilesystemWriteScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@prismux/core-contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@prismux/client-runtime/state/runtime";
import {
  proposedPlanTitle,
  stripDisplayedPlanMarkdown,
} from "@prismux/core-shared/proposedPlanText";
import { msg, T, useGT, Var } from "gt-react";
import {
  BookOpenIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClipboardCheckIcon,
  ClipboardListIcon,
  CopyIcon,
  DownloadIcon,
  FileTextIcon,
  FolderOutputIcon,
} from "lucide-react";
import { memo, useId, useState } from "react";
import { isMacPlatform } from "../../lib/utils";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  buildProposedPlanMarkdownFilename,
  downloadPlanAsTextFile,
  normalizePlanMarkdownForExport,
} from "~/proposedPlan";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ResolvedProposedPlan } from "./planReview.logic";

export interface PlanReviewPanelProps {
  readonly plan: ResolvedProposedPlan | null;
  readonly artifactKind?: "plan" | "walkthrough" | undefined;
  readonly walkthroughMarkdown?: string | undefined;
  readonly walkthroughTitle?: string | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly cwd: string | undefined;
  readonly workspaceRoot: string | undefined;
  readonly isWorking?: boolean;
  readonly isExecuting?: boolean;
  readonly canOperate?: boolean;
  readonly onExecutePlan?: ((plan: ResolvedProposedPlan) => void | Promise<void>) | undefined;
}

/**
 * AGY-style Artifact review sidebar panel: renders either the generated Implementation Plan
 * (with Proceed Ctrl+Enter CTA) or the post-execution Walkthrough change review.
 */
export const PlanReviewPanel = memo(function PlanReviewPanel({
  plan,
  artifactKind = "plan",
  walkthroughMarkdown,
  walkthroughTitle,
  environmentId,
  threadRef,
  cwd,
  workspaceRoot,
  isWorking = false,
  isExecuting = false,
  canOperate = true,
  onExecutePlan,
}: PlanReviewPanelProps) {
  const gt = useGT();
  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const [isSaveDialogOpen, setIsSaveDialogOpen] = useState(false);
  const [lastSavePath, setLastSavePath] = useState("");
  const [isSavingToWorkspace, setIsSavingToWorkspace] = useState(false);
  const writeProjectFile = useAtomCommand(projectEnvironment.writeFile, {
    reportFailure: false,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "plan",
      unavailableMessage: msg("Clipboard API is unavailable while copying plan."),
      failureMessage: msg("Failed to copy plan to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not copy plan"),
          description:
            error instanceof Error ? error.message : gt("An error occurred while copying."),
        }),
      );
    },
  });

  const isWalkthrough = artifactKind === "walkthrough" && Boolean(walkthroughMarkdown?.trim());
  const activeMarkdown = isWalkthrough
    ? (walkthroughMarkdown?.trim() ?? "")
    : (plan?.planMarkdown ?? "");
  const shortcutLabel = isMacPlatform(typeof navigator !== "undefined" ? navigator.platform : "")
    ? "⌘↵"
    : "Ctrl+↵";

  if (!isWalkthrough && (plan === null || plan.planMarkdown.trim().length === 0)) {
    return (
      <div
        data-plan-review-panel="empty"
        className="flex h-full min-h-0 flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <div className="flex size-10 items-center justify-center rounded-2xl border border-border/60 bg-muted/40 text-muted-foreground">
          <ClipboardListIcon className="size-5" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">
            <T>No generated plan yet</T>
          </p>
          <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
            <T>
              Use /plan to draft an implementation plan. Once generated, it opens here with a
              Proceed action.
            </T>
          </p>
        </div>
      </div>
    );
  }

  const title = isWalkthrough
    ? (walkthroughTitle ?? proposedPlanTitle(activeMarkdown) ?? gt("Walkthrough"))
    : (plan?.title ?? proposedPlanTitle(activeMarkdown) ?? gt("Implementation Plan"));
  const displayedMarkdown = stripDisplayedPlanMarkdown(activeMarkdown);
  const downloadFilename = isWalkthrough
    ? "walkthrough.md"
    : buildProposedPlanMarkdownFilename(activeMarkdown);
  const saveContents = normalizePlanMarkdownForExport(activeMarkdown);
  const executeDisabled =
    isWalkthrough ||
    !plan ||
    !canOperate ||
    !onExecutePlan ||
    isExecuting ||
    isWorking ||
    plan.streaming;

  const handleSaveToWorkspace = (savePath: string) => {
    const relativePath = savePath.trim();
    if (!workspaceRoot || !readEnvironmentScope(environmentId, AuthFilesystemWriteScope)) {
      return;
    }
    if (!relativePath) {
      toastManager.add({
        type: "warning",
        title: gt("Enter a workspace path"),
      });
      return;
    }
    setLastSavePath(savePath);
    setIsSavingToWorkspace(true);
    void (async () => {
      const result = await writeProjectFile({
        environmentId,
        input: {
          cwd: workspaceRoot,
          relativePath,
          contents: saveContents,
        },
      });
      setIsSavingToWorkspace(false);
      if (result._tag === "Success") {
        setIsSaveDialogOpen(false);
        toastManager.add({
          type: "success",
          title: gt("Plan saved to workspace"),
          description: result.value.relativePath,
        });
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt("Could not save plan"),
            description:
              error instanceof Error ? error.message : gt("An error occurred while saving."),
          }),
        );
      }
    })();
  };

  return (
    <div
      data-plan-review-panel="ready"
      data-artifact-kind={isWalkthrough ? "walkthrough" : "plan"}
      data-plan-id={plan ? String(plan.id) : undefined}
      className="flex h-full min-h-0 flex-col overflow-hidden"
    >
      {/* Top Artifact Identity & Export Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="secondary" className="shrink-0">
            {isWalkthrough ? (
              <BookOpenIcon className="size-3" aria-hidden="true" />
            ) : (
              <FileTextIcon className="size-3" aria-hidden="true" />
            )}
            <span>{isWalkthrough ? gt("Walkthrough") : gt("Implementation Plan")}</span>
          </Badge>
          <h2 className="truncate text-sm font-semibold text-foreground">{title}</h2>
          {isWalkthrough || !plan ? null : plan.streaming ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-3xs font-medium text-muted-foreground">
              <Spinner className="size-2.5" />
              <span>{gt("Drafting")}</span>
            </span>
          ) : plan.implemented ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-success/30 bg-success/12 px-2 py-0.5 text-3xs font-medium text-success-foreground">
              <CheckCircle2Icon className="size-2.5" aria-hidden="true" />
              <span>{gt("Executed")}</span>
            </span>
          ) : (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-3xs font-medium"
              style={{
                borderColor:
                  "var(--pmx-accent-border, color-mix(in srgb, var(--pmx-accent, var(--primary)) 35%, transparent))",
                backgroundColor:
                  "var(--pmx-accent-soft, color-mix(in srgb, var(--pmx-accent, var(--primary)) 12%, transparent))",
                color: "var(--pmx-accent-text, var(--pmx-accent, var(--primary)))",
              }}
            >
              <ClipboardCheckIcon className="size-2.5" aria-hidden="true" />
              <span>{gt("Ready", { $context: "plan review status badge" })}</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={isCopied ? gt("Copied!") : gt("Copy to clipboard")}
                  onClick={() => copyToClipboard(saveContents)}
                />
              }
            >
              {isCopied ? (
                <CheckIcon className="size-3.5 text-success-foreground" aria-hidden="true" />
              ) : (
                <CopyIcon className="size-3.5" aria-hidden="true" />
              )}
            </TooltipTrigger>
            <TooltipPopup side="bottom">
              {isCopied ? gt("Copied!") : gt("Copy to clipboard")}
            </TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt("Download as markdown")}
                  onClick={() => downloadPlanAsTextFile(downloadFilename, saveContents)}
                />
              }
            >
              <DownloadIcon className="size-3.5" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("Download as markdown")}</TooltipPopup>
          </Tooltip>
          {canWriteFiles && workspaceRoot ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt("Save to workspace")}
                    disabled={isSavingToWorkspace}
                    onClick={() => setIsSaveDialogOpen(true)}
                  />
                }
              >
                <FolderOutputIcon className="size-3.5" aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{gt("Save to workspace")}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {/* Rendered Plan Document */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <ChatMarkdown
          text={displayedMarkdown}
          cwd={cwd}
          environmentId={environmentId}
          threadRef={threadRef}
          isStreaming={!isWalkthrough && Boolean(plan?.streaming)}
          headingLevelOffset={2}
        />
      </div>

      {/* AGY-Style Sticky Bottom Action Bar (Plan mode only) */}
      {!isWalkthrough && plan ? (
        <div
          data-plan-review-footer="true"
          className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 bg-background/75 px-4 py-3 backdrop-blur-md"
        >
          <p className="min-w-0 flex-1 text-xs leading-snug text-muted-foreground">
            {plan.streaming
              ? gt("Drafting plan; Proceed will be ready shortly…")
              : isWorking
                ? gt("Wait for the active turn to finish before executing.")
                : plan.implemented
                  ? gt("Execution has started. Send feedback in chat to adjust if needed.")
                  : gt(
                      "Review this plan and click Proceed to switch out of Plan mode and implement it.",
                    )}
          </p>

          <button
            type="button"
            data-plan-execute-button="true"
            disabled={executeDisabled}
            onClick={() => {
              if (!executeDisabled && plan) {
                void onExecutePlan?.(plan);
              }
            }}
            className="pmx-plan-cta-pill inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold leading-none disabled:cursor-not-allowed disabled:opacity-55"
          >
            {isExecuting ? (
              <>
                <Spinner className="size-3.5" />
                <span>{gt("Proceeding…")}</span>
              </>
            ) : (
              <>
                <span>{plan.implemented ? gt("Run again") : gt("Proceed")}</span>
                {!plan.implemented ? (
                  <span className="font-mono text-2xs font-medium opacity-80">{shortcutLabel}</span>
                ) : null}
              </>
            )}
          </button>
        </div>
      ) : null}

      <Dialog
        open={isSaveDialogOpen}
        onOpenChange={(open) => {
          if (!isSavingToWorkspace) {
            setIsSaveDialogOpen(open);
          }
        }}
      >
        <DialogPopup className="max-w-xl">
          <SaveSidebarPlanForm
            initialPath={lastSavePath || downloadFilename}
            placeholder={downloadFilename}
            workspaceRoot={workspaceRoot}
            canWriteFiles={canWriteFiles}
            saving={isSavingToWorkspace}
            onCancel={() => setIsSaveDialogOpen(false)}
            onSave={handleSaveToWorkspace}
          />
        </DialogPopup>
      </Dialog>
    </div>
  );
});

function SaveSidebarPlanForm({
  initialPath,
  placeholder,
  workspaceRoot,
  canWriteFiles,
  saving,
  onCancel,
  onSave,
}: {
  readonly initialPath: string;
  readonly placeholder: string;
  readonly workspaceRoot: string | undefined;
  readonly canWriteFiles: boolean;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onSave: (path: string) => void;
}) {
  const gt = useGT();
  const [savePath, setSavePath] = useState(initialPath);
  const savePathInputId = useId();
  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Save plan to workspace</T>
        </DialogTitle>
        <DialogDescription>
          {workspaceRoot !== undefined ? (
            <T>
              Enter a path relative to{" "}
              <code>
                <Var>{workspaceRoot}</Var>
              </code>
              .
            </T>
          ) : (
            <T>
              Enter a path relative to <code>the workspace</code>.
            </T>
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <label htmlFor={savePathInputId} className="grid gap-1.5">
          <span className="text-xs font-medium text-foreground">
            <T>Workspace path</T>
          </span>
          <Input
            id={savePathInputId}
            value={savePath}
            onChange={(event) => setSavePath(event.target.value)}
            placeholder={placeholder}
            spellCheck={false}
            disabled={saving}
          />
        </label>
      </DialogPanel>
      <DialogFooter>
        <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" onClick={() => onSave(savePath)} disabled={!canWriteFiles || saving}>
          {saving ? gt("Saving...") : gt("Save")}
        </Button>
      </DialogFooter>
    </>
  );
}
