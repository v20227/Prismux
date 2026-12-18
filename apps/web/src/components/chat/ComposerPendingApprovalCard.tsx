/* oxlint-disable prismux/no-untranslated-copy -- Prismux Chinese-first approval guide card modeled after @fish-under-sea/dsh-approval-guide */
import { fullAccessOverrideExplanation } from "@prismux/client-runtime/state/thread-requests";
import type { ProviderApprovalDecision, RuntimeRequestId } from "@prismux/core-contracts";
import { explainApprovalOperation } from "@prismux/core-shared/approvalGuide";
import { useMessages } from "gt-react";
import {
  ChevronDownIcon,
  InfoIcon,
  MessageSquareWarningIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import { memo, useState } from "react";
import { cn } from "~/lib/utils";
import { type PendingApproval } from "../../session-logic";
import { Badge } from "../ui/badge";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";

export interface ComposerPendingApprovalSourceContext {
  readonly kind: "subagent" | "side-chat";
  readonly title: string;
}

export interface ComposerPendingApprovalCardProps {
  readonly approval: PendingApproval;
  readonly pendingCount: number;
  readonly isResponding: boolean;
  readonly canOperateThread: boolean;
  readonly isChiefWorkspace?: boolean;
  readonly sourceContext?: ComposerPendingApprovalSourceContext | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly className?: string | undefined;
  readonly onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

export const ComposerPendingApprovalCard = memo(function ComposerPendingApprovalCard({
  approval,
  pendingCount,
  isResponding,
  canOperateThread,
  isChiefWorkspace = false,
  sourceContext,
  errorMessage,
  className,
  onRespondToApproval,
}: ComposerPendingApprovalCardProps) {
  const messages = useMessages();
  const [guideCollapsed, setGuideCollapsed] = useState(false);

  const guide = explainApprovalOperation({
    requestKind: approval.requestKind,
    detail: approval.detail,
    reason: approval.reason,
    appName: approval.appName,
    isChiefWorkspace,
  });

  const isDanger = guide.level === "danger";
  const isInfo = guide.level === "info";
  const canRespond = canOperateThread && approval.responseCapability === "live";

  return (
    <section
      data-composer-pending-approval-card="true"
      data-approval-guide-scope={guide.scope}
      data-approval-source-kind={sourceContext?.kind}
      data-extreme-risk={guide.isExtremeHighRisk ? "1" : "0"}
      aria-label={sourceContext ? `${sourceContext.title} · ${guide.titleZh}` : guide.titleZh}
      className={cn("flex flex-col gap-2 px-3.5 py-2.5 text-xs", className)}
    >
      {/* Top Action Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {isDanger ? (
            <ShieldAlertIcon className="size-4 shrink-0 text-destructive" aria-hidden="true" />
          ) : isInfo ? (
            <ShieldCheckIcon className="size-4 shrink-0 text-info" aria-hidden="true" />
          ) : (
            <ShieldQuestionIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />
          )}
          {sourceContext ? (
            <span
              data-approval-source-badge="true"
              style={{
                borderColor:
                  "var(--pmx-accent-border, color-mix(in srgb, var(--primary) 32%, transparent))",
                backgroundColor:
                  "var(--pmx-accent-soft, color-mix(in srgb, var(--primary) 12%, transparent))",
                color: "var(--pmx-accent-text, var(--primary))",
              }}
              className="inline-flex max-w-48 shrink-0 items-center truncate rounded-full border px-2 py-0.5 text-3xs leading-none font-medium"
            >
              {sourceContext.kind === "side-chat" ? "旁路提问" : "子代理"} · {sourceContext.title}
            </span>
          ) : null}
          <span className="font-semibold text-foreground">{guide.titleZh}</span>
          <Badge variant={isDanger ? "error" : isInfo ? "info" : "warning"} size="sm">
            {guide.levelLabelZh}
          </Badge>
          {pendingCount > 1 ? (
            <Badge variant="outline" size="sm">
              1 / {pendingCount}
            </Badge>
          ) : null}
          {isChiefWorkspace ? (
            <Badge variant="info" size="sm" className="gap-1">
              <MessageSquareWarningIcon className="size-3" aria-hidden="true" />
              已同步推送至主人 QQ 私聊
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setGuideCollapsed((prev) => !prev)}
            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/6 hover:text-foreground"
            aria-expanded={!guideCollapsed}
          >
            <InfoIcon className="size-3" aria-hidden="true" />
            <span>{guideCollapsed ? "展开说明" : "收起说明"}</span>
            <ChevronDownIcon
              className={cn(
                "size-3 transition-transform duration-150",
                !guideCollapsed && "rotate-180",
              )}
              aria-hidden="true"
            />
          </button>
          <ComposerPendingApprovalActions
            presentation="composer"
            requestId={approval.requestId}
            isResponding={isResponding}
            canRespond={canRespond}
            disabled={!canOperateThread}
            options={approval.options}
            onRespondToApproval={onRespondToApproval}
          />
        </div>
      </div>

      {/* Original Command / Target Detail */}
      {approval.detail ? (
        <pre
          data-approval-raw-detail="true"
          className="max-h-28 overflow-auto rounded-lg border border-border/65 bg-background/70 px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all text-foreground select-text"
        >
          {approval.detail}
        </pre>
      ) : null}

      {/* Structured Chinese Approval Guide Card (What / Impact & Risk / Facts / Advice) */}
      <div
        aria-hidden={guideCollapsed}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none",
          guideCollapsed ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100",
        )}
      >
        <div className="overflow-hidden">
          <div
            data-approval-guide-card="true"
            className={cn(
              "flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-[11.5px] leading-relaxed",
              isDanger
                ? "border-destructive/35 bg-destructive/8"
                : isInfo
                  ? "border-info/30 bg-info/7"
                  : "border-warning/35 bg-warning/8",
            )}
          >
            <div className="grid gap-1.5 sm:grid-cols-2">
              <div className="space-y-0.5">
                <div className="text-[11px] font-semibold text-muted-foreground">
                  这次审批正在做什么
                </div>
                <div className="text-foreground">{guide.whatZh}</div>
              </div>
              <div className="space-y-0.5">
                <div
                  className={cn(
                    "text-[11px] font-semibold",
                    isDanger
                      ? "text-destructive"
                      : isInfo
                        ? "text-info"
                        : "text-warning-foreground",
                  )}
                >
                  会影响什么与风险评估
                </div>
                <div className="text-foreground">{guide.impactZh}</div>
              </div>
            </div>

            {guide.facts.length > 0 ? (
              <ul className="mt-0.5 flex flex-wrap gap-x-4 gap-y-1 border-t border-border/45 pt-1.5 text-[11px]">
                {guide.facts.map((fact, idx) => (
                  <li key={`${fact.label}-${idx}`} className="flex min-w-0 items-baseline gap-1">
                    <span className="shrink-0 font-medium text-muted-foreground">
                      {fact.label}：
                    </span>
                    <span className="break-words text-foreground/90">{fact.value}</span>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="text-[11px] text-muted-foreground">{guide.adviceZh}</div>
          </div>
        </div>
      </div>

      {approval.fullAccessOverride ? (
        <p className="text-[11px] text-muted-foreground">
          {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
        </p>
      ) : null}

      {approval.responseCapability !== "live" ? (
        <p className="text-[11px] text-warning">
          {sourceContext
            ? "子会话底层代理进程已离线，请中断或重启该子会话后再响应此审批。"
            : "底层代理进程已离线，请中断或重启会话后再响应此审批。"}
        </p>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-2xs text-destructive">
          {errorMessage}
        </p>
      ) : null}
    </section>
  );
});
