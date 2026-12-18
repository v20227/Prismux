import { Spinner } from "~/components/ui/spinner";

import { Toast } from "@base-ui/react/toast";
import { msg, useGT } from "gt-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { type ScopedThreadRef, type ThreadId } from "@prismux/core-contracts";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  XIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CopyIcon,
  LayersIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { Button, buttonVariants } from "~/components/ui/button";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  buildVisibleToastLayout,
  hasVisibleToastAction,
  shouldHideCollapsedToastContent,
  shouldRenderThreadScopedToast,
} from "./toast.logic";
import {
  buildToastDedupeSignature,
  findRecentDuplicateToastId,
  isToastLoadingWatchdog,
  recordToastDedupeEntry,
  removeToastDedupeById,
  resolveEffectiveToastTimeoutMs,
  resolveToastCategory,
  selectVisibleToastsForViewport,
  shouldPauseToastCountdown,
  TOAST_DEFAULT_TTL_MS,
  TOAST_EXPANDED_AUTO_COLLAPSE_MS,
  type ToastDedupeRecord,
  type UnifiedToastCategory,
} from "./toastLifecycle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";
import { useThreadRouteTarget } from "~/hooks/useThreadRouteTarget";

export type ThreadToastData = {
  threadRef?: ScopedThreadRef | null;
  threadId?: ThreadId | null;
  leadingIcon?: ReactNode;
  tooltipStyle?: boolean;
  onClose?: (() => void) | undefined;
  onAutoDismiss?: (() => void) | undefined;
  /** @deprecated Legacy visible-only timeout hint; unified lifecycle engine handles TTL automatically. */
  dismissAfterVisibleMs?: number;
  category?: UnifiedToastCategory;
  dedupeKey?: string;
  toastDomId?: string;
  customContent?: ReactNode;
  hideProgressBar?: boolean;
  hideCopyButton?: boolean;
  additionalActions?: ReadonlyArray<{
    id: string;
    props: ComponentPropsWithoutRef<"button">;
  }>;
  secondaryActionProps?: ComponentPropsWithoutRef<"button">;
  secondaryActionVariant?:
    | "default"
    | "destructive"
    | "destructive-outline"
    | "ghost"
    | "link"
    | "outline"
    | "secondary";
  expandableContent?: ReactNode;
  expandableLabels?: { expand?: string; collapse?: string };
  expandableDescriptionTrigger?: boolean;
  actionLayout?: "inline" | "stacked-end";
  actionVariant?:
    | "default"
    | "destructive"
    | "destructive-outline"
    | "ghost"
    | "link"
    | "outline"
    | "secondary";
  /** @internal Normalized effective timeout (ms) resolved by the unified lifecycle manager. */
  _effectiveTimeoutMs?: number | null;
  /** @internal Monotonic revision bumped on add/update so timers and progress bars refresh cleanly. */
  _revision?: number;
};

type BaseToastManager = ReturnType<typeof Toast.createToastManager<ThreadToastData>>;
type ToastManagerListener = Parameters<BaseToastManager[" subscribe"]>[0];
type ToastManagerEvent = Parameters<ToastManagerListener>[0];

interface ManagedToastMeta {
  readonly type: string | undefined;
  readonly category: UnifiedToastCategory | undefined;
  readonly effectiveTimeoutMs: number | null;
  readonly revision: number;
  readonly data: ThreadToastData | undefined;
}

/**
 * base-ui's manager drops events while no provider is subscribed. App services raise toasts
 * from before the first render (and while the root error view replaces the providers), so hold
 * those until a provider listens.
 */
function createBufferedToastManager(options?: {
  readonly enforceUnifiedLifecycle?: boolean;
}): BaseToastManager {
  const enforceUnifiedLifecycle = options?.enforceUnifiedLifecycle === true;
  const manager = Toast.createToastManager<ThreadToastData>();
  const listeners = new Set<ToastManagerListener>();
  const pending: ToastManagerEvent[] = [];
  const seenDedupe = new Map<string, ToastDedupeRecord>();
  const activeMeta = new Map<string, ManagedToastMeta>();

  manager[" subscribe"]((event) => {
    if (event.action === "close") {
      activeMeta.delete(event.options.id);
      removeToastDedupeById(seenDedupe, event.options.id);
    }
    if (listeners.size === 0) {
      pending.push(event);
      return;
    }
    for (const listener of listeners) listener(event);
  });

  if (!enforceUnifiedLifecycle) {
    return {
      ...manager,
      " subscribe"(listener) {
        listeners.add(listener);
        for (const event of pending.splice(0)) listener(event);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  }

  return {
    ...manager,
    add(addOptions) {
      const nowMs = Date.now();
      const effectiveTimeoutMs = resolveEffectiveToastTimeoutMs({
        type: addOptions.type,
        category: addOptions.data?.category,
        timeout: addOptions.timeout,
        dismissAfterVisibleMs: addOptions.data?.dismissAfterVisibleMs,
      });
      const signature = buildToastDedupeSignature({
        dedupeKey: addOptions.data?.dedupeKey,
        type: addOptions.type,
        title: addOptions.title,
        description: addOptions.description,
      });
      const duplicateId = findRecentDuplicateToastId(seenDedupe, signature, nowMs);
      if (duplicateId !== null && activeMeta.has(duplicateId)) {
        const previous = activeMeta.get(duplicateId);
        const nextRevision = (previous?.revision ?? 0) + 1;
        const mergedData: ThreadToastData = {
          ...addOptions.data,
          _effectiveTimeoutMs: effectiveTimeoutMs,
          _revision: nextRevision,
        };
        activeMeta.set(duplicateId, {
          type: addOptions.type,
          category: addOptions.data?.category,
          effectiveTimeoutMs,
          revision: nextRevision,
          data: mergedData,
        });
        recordToastDedupeEntry(seenDedupe, signature, duplicateId, nowMs);
        manager.update(duplicateId, {
          ...addOptions,
          timeout: 0,
          data: mergedData,
        });
        return duplicateId;
      }

      const nextData: ThreadToastData = {
        ...addOptions.data,
        _effectiveTimeoutMs: effectiveTimeoutMs,
        _revision: 1,
      };
      // Force Base UI's internal timer to 0 so window.blur cannot freeze countdowns;
      // ToastCardItem owns all deterministic auto-dismiss timers and progress bars.
      const id = manager.add({
        ...addOptions,
        timeout: 0,
        data: nextData,
      });
      activeMeta.set(id, {
        type: addOptions.type,
        category: addOptions.data?.category,
        effectiveTimeoutMs,
        revision: 1,
        data: nextData,
      });
      recordToastDedupeEntry(seenDedupe, signature, id, nowMs);
      return id;
    },
    update(id, updateOptions) {
      if (typeof updateOptions === "function") {
        manager.update(id, updateOptions);
        return;
      }
      const previous = activeMeta.get(id);
      const nextType = updateOptions.type !== undefined ? updateOptions.type : previous?.type;
      const mergedIncomingData =
        updateOptions.data !== undefined
          ? { ...previous?.data, ...updateOptions.data }
          : previous?.data;
      const nextCategory = mergedIncomingData?.category ?? previous?.category;
      const effectiveTimeoutMs =
        updateOptions.timeout !== undefined ||
        updateOptions.type !== undefined ||
        updateOptions.data?.category !== undefined ||
        updateOptions.data?.dismissAfterVisibleMs !== undefined
          ? resolveEffectiveToastTimeoutMs({
              type: nextType,
              category: nextCategory,
              timeout: updateOptions.timeout,
              dismissAfterVisibleMs: mergedIncomingData?.dismissAfterVisibleMs,
            })
          : (previous?.effectiveTimeoutMs ??
            resolveEffectiveToastTimeoutMs({
              type: nextType,
              category: nextCategory,
            }));
      const nextRevision = (previous?.revision ?? 0) + 1;
      const nextData: ThreadToastData = {
        ...mergedIncomingData,
        _effectiveTimeoutMs: effectiveTimeoutMs,
        _revision: nextRevision,
      };
      activeMeta.set(id, {
        type: nextType,
        category: nextCategory,
        effectiveTimeoutMs,
        revision: nextRevision,
        data: nextData,
      });
      manager.update(id, {
        ...updateOptions,
        timeout: 0,
        data: nextData,
      });
    },
    close(id) {
      if (id !== undefined) {
        activeMeta.delete(id);
        removeToastDedupeById(seenDedupe, id);
      } else {
        activeMeta.clear();
        seenDedupe.clear();
      }
      manager.close(id);
    },
    " subscribe"(listener) {
      listeners.add(listener);
      for (const event of pending.splice(0)) listener(event);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const toastManager = createBufferedToastManager({ enforceUnifiedLifecycle: true });
const anchoredToastManager = createBufferedToastManager({ enforceUnifiedLifecycle: false });
type ToastId = ReturnType<typeof toastManager.add>;

const TOAST_ICONS = {
  error: CircleAlertIcon,
  info: InfoIcon,
  loading: Spinner,
  success: CircleCheckIcon,
  warning: TriangleAlertIcon,
} as const;

const ERROR_DESCRIPTION_CLAMP_MIN_CHARS = 180;
function errorDescriptionClampClass(type: unknown, description: unknown): string | undefined {
  if (type !== "error" || typeof description !== "string") {
    return undefined;
  }
  if (description.length < ERROR_DESCRIPTION_CLAMP_MIN_CHARS) {
    return undefined;
  }
  return "line-clamp-4";
}

const toastCornerDismissClass = "absolute z-20 -top-1.5 -right-1.5";
const toastCornerOrbClass = cn(
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/60 bg-popover/92 text-muted-foreground shadow-sm outline-none backdrop-blur-sm",
  "motion-press hover:bg-popover hover:text-foreground active:scale-90",
  "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
);

function handleToastDismissClick(
  manager: typeof toastManager | typeof anchoredToastManager,
  toastId: ToastId,
  onClose: (() => void) | undefined,
) {
  onClose?.();
  manager.close(toastId);
}

function CopyErrorButton({ text }: { text: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-message",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-message."),
      failureMessage: msg("Failed to copy error-message to the clipboard."),
    },
  });
  const gt = useGT();
  const label = isCopied ? gt("Copied error") : gt("Copy error");

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-micro"
            variant="ghost-muted"
            aria-label={label}
            className="[--control-icon-color:currentColor] rounded-md text-muted-foreground/80 hover:bg-transparent hover:text-muted-foreground"
            onClick={() => copyToClipboard(text)}
          />
        }
      >
        {isCopied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

const toastExpandablePanelClassName =
  "mt-2 max-h-40 min-h-0 overflow-y-auto overscroll-contain pr-0.5 select-text";

function ToastExpandableSection({
  children,
  labels,
  onExpandedChange,
}: {
  children: ReactNode;
  labels: { expand?: string; collapse?: string };
  onExpandedChange?: ((expanded: boolean) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const gt = useGT();
  const expandLabel = labels.expand ?? gt("Show details");
  const collapseLabel = labels.collapse ?? gt("Hide details");

  return (
    <div className="min-w-0">
      <button
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-1 rounded-md py-0.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        onClick={() => {
          const next = !open;
          setOpen(next);
          onExpandedChange?.(next);
        }}
        type="button"
      >
        {open ? (
          <ChevronUpIcon className="size-3.5 shrink-0 opacity-80" strokeWidth={2.25} />
        ) : (
          <ChevronDownIcon className="size-3.5 shrink-0 opacity-80" strokeWidth={2.25} />
        )}
        {open ? collapseLabel : expandLabel}
      </button>
      {open ? <div className={toastExpandablePanelClassName}>{children}</div> : null}
    </div>
  );
}

function ToastDescriptionAndExpandable({
  toastData,
  toastDescription,
  toastType,
  onExpandedChange,
}: {
  toastData: ThreadToastData | undefined;
  toastDescription: unknown;
  toastType: unknown;
  onExpandedChange?: ((expanded: boolean) => void) | undefined;
}) {
  const expandableContent = toastData?.expandableContent;
  const labels = toastData?.expandableLabels ?? {};
  const descriptionTrigger = toastData?.expandableDescriptionTrigger ?? false;
  const gt = useGT();
  const descriptionClassName = cn(
    "min-w-0 select-text wrap-break-word text-muted-foreground",
    errorDescriptionClampClass(toastType, toastDescription),
  );
  const [open, setOpen] = useState(false);

  if (!expandableContent) {
    return <Toast.Description className={descriptionClassName} data-slot="toast-description" />;
  }

  if (!descriptionTrigger) {
    return (
      <>
        <Toast.Description className={descriptionClassName} data-slot="toast-description" />
        <ToastExpandableSection labels={labels} onExpandedChange={onExpandedChange}>
          {expandableContent}
        </ToastExpandableSection>
      </>
    );
  }

  const expandLabel = labels.expand ?? gt("Show details");
  const collapseLabel = labels.collapse ?? gt("Hide details");

  const toggle = () => {
    const next = !open;
    setOpen(next);
    onExpandedChange?.(next);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    }
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <div
              aria-label={open ? collapseLabel : expandLabel}
              aria-expanded={open}
              className={cn(
                "group flex min-w-0 w-full cursor-pointer select-none items-start gap-1.5 rounded-sm text-left outline-none ring-offset-background",
                "transition-colors hover:bg-muted/40",
                "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
              )}
              onClick={toggle}
              onKeyDown={onKeyDown}
              role="button"
              tabIndex={0}
            />
          }
        >
          <div className="min-w-0 flex-1">
            <Toast.Description
              className={cn(
                "min-w-0 select-none wrap-break-word text-muted-foreground",
                errorDescriptionClampClass(toastType, toastDescription),
                "underline-offset-2 decoration-muted-foreground/60 group-hover:underline",
              )}
              data-slot="toast-description"
            />
          </div>
          {open ? (
            <ChevronUpIcon
              aria-hidden
              className="size-3.5 h-lh shrink-0 text-muted-foreground opacity-80"
              strokeWidth={2.25}
            />
          ) : (
            <ChevronDownIcon
              aria-hidden
              className="size-3.5 h-lh shrink-0 text-muted-foreground opacity-80"
              strokeWidth={2.25}
            />
          )}
        </TooltipTrigger>
        <TooltipPopup side="top">{open ? collapseLabel : expandLabel}</TooltipPopup>
      </Tooltip>
      {open ? <div className={toastExpandablePanelClassName}>{expandableContent}</div> : null}
    </>
  );
}

type ToastIconComponent = (typeof TOAST_ICONS)[keyof typeof TOAST_ICONS];

interface ToastBodyDescriptor {
  readonly Icon: ToastIconComponent | null | undefined;
  readonly stackedActionLayout: boolean;
  readonly actionVariant: NonNullable<ThreadToastData["actionVariant"]>;
  readonly secondaryActionVariant: NonNullable<ThreadToastData["secondaryActionVariant"]>;
  readonly copyErrorText: string | null;
  readonly hasTrailingControls: boolean;
  readonly inlineContentEndPad: string;
}

function deriveToastBodyDescriptor(toast: {
  readonly type?: string | undefined;
  readonly description?: unknown;
  readonly actionProps?: unknown;
  readonly data?: ThreadToastData | undefined;
}): ToastBodyDescriptor {
  const Icon = toast.type ? TOAST_ICONS[toast.type as keyof typeof TOAST_ICONS] : null;
  const stackedActionLayout =
    hasVisibleToastAction(toast.actionProps) && toast.data?.actionLayout === "stacked-end";
  const actionVariant: NonNullable<ThreadToastData["actionVariant"]> =
    toast.data?.actionVariant ?? "default";
  const secondaryActionVariant: NonNullable<ThreadToastData["secondaryActionVariant"]> =
    toast.data?.secondaryActionVariant ?? "outline";
  const copyErrorText =
    toast.type === "error" && typeof toast.description === "string" && !toast.data?.hideCopyButton
      ? toast.description
      : null;
  const hasAdditionalActions = (toast.data?.additionalActions?.length ?? 0) > 0;
  const hasSecondaryAction = toast.data?.secondaryActionProps !== undefined;
  const hasTrailingControls =
    copyErrorText !== null ||
    hasVisibleToastAction(toast.actionProps) ||
    hasAdditionalActions ||
    hasSecondaryAction;
  const inlineContentEndPad = hasTrailingControls ? "pr-6" : "pr-3.5";
  return {
    Icon,
    stackedActionLayout,
    actionVariant,
    secondaryActionVariant,
    copyErrorText,
    hasTrailingControls,
    inlineContentEndPad,
  };
}

interface ToastBodyContentProps extends ToastBodyDescriptor {
  readonly actionProps: { readonly children?: ReactNode } | undefined;
  readonly toastData: ThreadToastData | undefined;
  readonly toastDescription: unknown;
  readonly toastType: unknown;
  readonly onExpandedChange?: (expanded: boolean) => void;
}

function ToastBodyContent({
  stackedActionLayout,
  Icon,
  copyErrorText,
  actionProps,
  actionVariant,
  secondaryActionVariant,
  hasTrailingControls,
  toastData,
  toastDescription,
  toastType,
  onExpandedChange,
}: ToastBodyContentProps) {
  if (toastData?.customContent !== undefined) {
    return <>{toastData.customContent}</>;
  }
  const additionalActions = toastData?.additionalActions ?? [];
  const secondaryActionProps = toastData?.secondaryActionProps;
  const leadingIcon = toastData?.leadingIcon;
  const { className: secondaryActionClassName, ...secondaryActionRest } =
    secondaryActionProps ?? {};

  return (
    <>
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-col gap-0.5",
          stackedActionLayout ? "pr-5" : "flex-1",
        )}
      >
        <div
          className={cn(
            "flex min-w-0 gap-2",
            !stackedActionLayout && !hasTrailingControls && "pr-6",
          )}
        >
          {leadingIcon ? (
            <div
              className="flex h-lh w-4 shrink-0 items-center justify-center"
              data-slot="toast-icon"
            >
              {leadingIcon}
            </div>
          ) : Icon ? (
            <div
              className="[&>svg]:h-lh [&>svg]:w-4 [&_svg]:pointer-events-none [&_svg]:shrink-0"
              data-slot="toast-icon"
            >
              <Icon className="in-data-[type=error]:text-destructive in-data-[type=info]:text-info in-data-[type=success]:text-success in-data-[type=warning]:text-warning in-data-[type=loading]:opacity-80" />
            </div>
          ) : null}
          <Toast.Title className="min-w-0 wrap-break-word font-medium" data-slot="toast-title" />
        </div>
        <ToastDescriptionAndExpandable
          onExpandedChange={onExpandedChange}
          toastData={toastData}
          toastDescription={toastDescription}
          toastType={toastType}
        />
      </div>
      {hasTrailingControls ? (
        <div
          className={cn(
            "flex items-center gap-1.5",
            stackedActionLayout ? "w-full justify-end" : "shrink-0",
          )}
        >
          {copyErrorText !== null ? <CopyErrorButton text={copyErrorText} /> : null}
          {additionalActions.map(({ id, props: { className, ...props } }) => (
            <Button
              {...props}
              className={className}
              key={id}
              size="xs"
              type="button"
              variant={secondaryActionVariant}
            />
          ))}
          {secondaryActionProps ? (
            <Button
              {...secondaryActionRest}
              className={secondaryActionClassName}
              size="xs"
              type="button"
              variant={secondaryActionVariant}
            />
          ) : null}
          {hasVisibleToastAction(actionProps) ? (
            <Toast.Action
              className={cn(buttonVariants({ size: "xs", variant: actionVariant }), "shrink-0")}
              data-slot="toast-action"
            >
              {actionProps?.children}
            </Toast.Action>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

type ToastPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

interface ToastProviderProps extends Toast.Provider.Props {
  position?: ToastPosition;
}

function useActiveThreadRefFromRoute(): ScopedThreadRef | null {
  const routeTarget = useThreadRouteTarget();
  const activeDraftSession = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );

  if (routeTarget?.kind === "server") {
    return routeTarget.threadRef;
  }
  if (routeTarget?.kind === "draft" && activeDraftSession) {
    return {
      environmentId: activeDraftSession.environmentId,
      threadId: activeDraftSession.threadId,
    };
  }
  return null;
}

function toastProgressBarColorClass(
  type: string | undefined,
  category: UnifiedToastCategory | undefined,
): string {
  const resolved = resolveToastCategory(type, category);
  switch (resolved) {
    case "error":
      return "bg-destructive/75";
    case "warning":
      return "bg-warning/80";
    case "success":
      return "bg-success/80";
    case "loading":
      return "bg-muted-foreground/50";
    case "info":
      return "bg-info/75";
    case "undo":
    case "update":
    case "star":
    case "approval":
      return "bg-primary/75";
  }
}

type ToastObject = ReturnType<typeof Toast.useToastManager<ThreadToastData>>["toasts"][number];

function ToastCardItem({
  toast,
  visibleIndex,
  offsetY,
  position,
  isTop,
  hasQueue,
  isQueueExpanded,
  hideCollapsedContent,
  onExpandQueue,
}: {
  readonly toast: ToastObject;
  readonly visibleIndex: number;
  readonly offsetY: number;
  readonly position: ToastPosition;
  readonly isTop: boolean;
  readonly hasQueue: boolean;
  readonly isQueueExpanded: boolean;
  readonly hideCollapsedContent: boolean;
  readonly onExpandQueue: () => void;
}) {
  const gt = useGT();
  const [hovered, setHovered] = useState(false);
  const [focusedWithin, setFocusedWithin] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const effectiveTimeoutMs =
    toast.data?._effectiveTimeoutMs !== undefined
      ? toast.data._effectiveTimeoutMs
      : resolveEffectiveToastTimeoutMs({
          type: toast.type,
          category: toast.data?.category,
          timeout: toast.timeout,
          dismissAfterVisibleMs: toast.data?.dismissAfterVisibleMs,
        });
  const revision = toast.data?._revision ?? 1;
  const isWatchdog = isToastLoadingWatchdog({
    type: toast.type,
    category: toast.data?.category,
  });
  const paused = shouldPauseToastCountdown({
    hovered,
    focusedWithin,
    detailsExpanded,
  });

  const remainingMsRef = useRef<number | null>(effectiveTimeoutMs);
  const trackedRevisionRef = useRef<string>("");
  const callbacksRef = useRef({
    onClose: toast.data?.onClose,
    onAutoDismiss: toast.data?.onAutoDismiss,
    data: toast.data,
  });

  const timerKey = `${toast.id}:${revision}:${effectiveTimeoutMs ?? "none"}`;

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- sync latest toast callbacks for timer expiry without restarting countdown
  useEffect(() => {
    callbacksRef.current = {
      onClose: toast.data?.onClose,
      onAutoDismiss: toast.data?.onAutoDismiss,
      data: toast.data,
    };
  }, [toast.data]);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- deterministic auto-dismiss timer immune to window.blur
  useEffect(() => {
    if (trackedRevisionRef.current !== timerKey) {
      trackedRevisionRef.current = timerKey;
      remainingMsRef.current = effectiveTimeoutMs;
    }
    if (effectiveTimeoutMs === null || effectiveTimeoutMs <= 0) return;
    if (typeof window === "undefined") return;
    if (paused) return;

    const currentRemaining = remainingMsRef.current ?? effectiveTimeoutMs;
    const expireToast = () => {
      remainingMsRef.current = 0;
      if (isWatchdog) {
        toastManager.update(toast.id, {
          type: "warning",
          description: gt("Background operation timed out. You can dismiss this notice."),
          timeout: TOAST_DEFAULT_TTL_MS.error,
          data: {
            ...callbacksRef.current.data,
            category: "warning",
          },
        });
        return;
      }
      if (callbacksRef.current.onAutoDismiss) {
        callbacksRef.current.onAutoDismiss();
        return;
      }
      handleToastDismissClick(toastManager, toast.id, callbacksRef.current.onClose);
    };

    if (currentRemaining <= 0) {
      expireToast();
      return;
    }

    const startedAtMs = Date.now();
    const timerId = window.setTimeout(expireToast, currentRemaining);
    return () => {
      window.clearTimeout(timerId);
      const elapsed = Math.max(0, Date.now() - startedAtMs);
      if (remainingMsRef.current !== null && remainingMsRef.current > 0) {
        remainingMsRef.current = Math.max(0, currentRemaining - elapsed);
      }
    };
  }, [effectiveTimeoutMs, gt, isWatchdog, paused, timerKey, toast.id]);

  const bodyDescriptor = deriveToastBodyDescriptor(toast);
  const { stackedActionLayout, inlineContentEndPad } = bodyDescriptor;
  const showProgressBar =
    !toast.data?.hideProgressBar &&
    effectiveTimeoutMs !== null &&
    effectiveTimeoutMs > 0 &&
    !hideCollapsedContent;

  return (
    <Toast.Root
      className={cn(
        "dialog-glass absolute z-[calc(9999-var(--toast-index))] w-full overflow-visible select-none rounded-2xl border border-border/70 text-popover-foreground shadow-glass-pop dark:shadow-glass-pop-dark motion-toast",
        "data-[position*=right]:right-0 data-[position*=right]:left-auto",
        "data-[position*=left]:right-auto data-[position*=left]:left-0",
        "data-[position*=center]:right-0 data-[position*=center]:left-0",
        "data-[position*=top]:top-0 data-[position*=top]:bottom-auto data-[position*=top]:origin-top",
        "data-[position*=bottom]:top-auto data-[position*=bottom]:bottom-0 data-[position*=bottom]:origin-bottom",
        "after:absolute after:left-0 after:h-[calc(var(--toast-gap)+1px)] after:w-full",
        "data-[position*=top]:after:top-full",
        "data-[position*=bottom]:after:bottom-full",
        visibleIndex > 0 && !isQueueExpanded
          ? "not-data-expanded:[--toast-calc-height:var(--toast-frontmost-height)] data-expanded:[--toast-calc-height:max(var(--toast-frontmost-height,var(--toast-height)),var(--toast-height))]"
          : "[--toast-calc-height:max(var(--toast-frontmost-height,var(--toast-height)),var(--toast-height))]",
        "[--toast-gap:--spacing(3)] [--toast-peek:--spacing(3)] [--toast-scale:calc(max(0,1-(var(--toast-index)*.1)))] [--toast-shrink:calc(1-var(--toast-scale))]",
        // Base UI measures with height:auto; --toast-height as min-height would prevent shrinking.
        visibleIndex > 0 && !isQueueExpanded
          ? "not-data-expanded:h-(--toast-calc-height) data-expanded:h-auto"
          : "h-auto",
        "data-[position*=top]:[--toast-calc-offset-y:calc(var(--toast-offset-y)+var(--toast-index)*var(--toast-gap)+var(--toast-swipe-movement-y))]",
        "data-[position*=bottom]:[--toast-calc-offset-y:calc(var(--toast-offset-y)*-1+var(--toast-index)*var(--toast-gap)*-1+var(--toast-swipe-movement-y))]",
        isQueueExpanded
          ? "transform-[translateX(var(--toast-swipe-movement-x))_translateY(var(--toast-calc-offset-y))]"
          : cn(
              "data-[position*=top]:transform-[translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--toast-peek))+(var(--toast-shrink)*var(--toast-calc-height))))_scale(var(--toast-scale))]",
              "data-[position*=bottom]:transform-[translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)-(var(--toast-index)*var(--toast-peek))-(var(--toast-shrink)*var(--toast-calc-height))))_scale(var(--toast-scale))]",
              "data-position:data-expanded:transform-[translateX(var(--toast-swipe-movement-x))_translateY(var(--toast-calc-offset-y))]",
            ),
        hasQueue && !isQueueExpanded && visibleIndex > 0 && "cursor-pointer",
        "data-limited:opacity-0",
        "data-[position*=top]:data-starting-style:transform-[translateY(calc(-100%-var(--toast-inset)))]",
        "data-[position*=bottom]:data-starting-style:transform-[translateY(calc(100%+var(--toast-inset)))]",
        "data-[position*=top]:data-[position*=right]:data-starting-style:transform-[translateX(calc(100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-[position*=bottom]:data-[position*=right]:data-starting-style:transform-[translateX(calc(100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-ending-style:opacity-0",
        "data-ending-style:not-data-limited:not-data-swipe-direction:transform-[translateY(calc(100%+var(--toast-inset)))]",
        "data-[position*=top]:data-[position*=right]:data-ending-style:not-data-limited:not-data-swipe-direction:transform-[translateX(calc(100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-[position*=bottom]:data-[position*=right]:data-ending-style:not-data-limited:not-data-swipe-direction:transform-[translateX(calc(100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-ending-style:data-[swipe-direction=left]:transform-[translateX(calc(var(--toast-swipe-movement-x)-100%-var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-ending-style:data-[swipe-direction=right]:transform-[translateX(calc(var(--toast-swipe-movement-x)+100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-ending-style:data-[swipe-direction=up]:transform-[translateY(calc(var(--toast-swipe-movement-y)-100%-var(--toast-inset)))]",
        "data-ending-style:data-[swipe-direction=down]:transform-[translateY(calc(var(--toast-swipe-movement-y)+100%+var(--toast-inset)))]",
        "data-expanded:data-ending-style:data-[swipe-direction=left]:transform-[translateX(calc(var(--toast-swipe-movement-x)-100%-var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=right]:transform-[translateX(calc(var(--toast-swipe-movement-x)+100%+var(--toast-inset)))_translateY(var(--toast-calc-offset-y))]",
        "data-expanded:data-ending-style:data-[swipe-direction=up]:transform-[translateY(calc(var(--toast-swipe-movement-y)-100%-var(--toast-inset)))]",
        "data-expanded:data-ending-style:data-[swipe-direction=down]:transform-[translateY(calc(var(--toast-swipe-movement-y)+100%+var(--toast-inset)))]",
      )}
      data-paused={paused ? "true" : "false"}
      data-position={position}
      data-queue-expanded={isQueueExpanded ? "true" : "false"}
      data-toast-id={toast.data?.toastDomId ?? String(toast.id)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusedWithin(false);
        }
      }}
      onClick={hasQueue && !isQueueExpanded && visibleIndex > 0 ? onExpandQueue : undefined}
      onFocus={() => setFocusedWithin(true)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={
        {
          "--toast-index": visibleIndex,
          "--toast-offset-y": `${offsetY}px`,
        } as CSSProperties
      }
      swipeDirection={
        position.includes("center")
          ? [isTop ? "up" : "down"]
          : position.includes("left")
            ? ["left", isTop ? "up" : "down"]
            : ["right", isTop ? "up" : "down"]
      }
      toast={toast}
    >
      <div className={toastCornerDismissClass}>
        <button
          aria-label={gt("Dismiss notification")}
          className={toastCornerOrbClass}
          data-slot="toast-close"
          onClick={() => handleToastDismissClick(toastManager, toast.id, toast.data?.onClose)}
          type="button"
        >
          <XIcon className="size-3" strokeWidth={2.25} />
        </button>
      </div>
      <Toast.Content
        className={cn(
          // overflow-x:clip preserves visible vertical overflow; hidden would force overflow-y:auto
          // and clip detail panels.
          "pointer-events-auto min-h-0 overflow-y-visible pl-3.5 text-sm transition-opacity duration-250 [overflow-x:clip] data-expanded:opacity-100",
          toast.data?.customContent !== undefined
            ? "p-3.5"
            : stackedActionLayout
              ? "flex flex-col gap-2 py-2.5 pr-3.5"
              : cn("py-3", "flex items-center justify-between gap-1.5", inlineContentEndPad),
          hideCollapsedContent &&
            "not-data-expanded:pointer-events-none not-data-expanded:opacity-0",
        )}
      >
        <ToastBodyContent
          {...bodyDescriptor}
          actionProps={toast.actionProps}
          onExpandedChange={setDetailsExpanded}
          toastData={toast.data}
          toastDescription={toast.description}
          toastType={toast.type}
        />
      </Toast.Content>
      {showProgressBar ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
        >
          <div className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground/8">
            <div
              className={cn(
                "pmx-toast-progress-bar h-full w-full",
                toastProgressBarColorClass(toast.type, toast.data?.category),
              )}
              data-slot="toast-progress"
              key={timerKey}
              style={{
                animationDuration: `${effectiveTimeoutMs}ms`,
                animationPlayState: paused ? "paused" : "running",
              }}
            />
          </div>
        </div>
      ) : null}
    </Toast.Root>
  );
}

function ToastProvider({
  children,
  position = "bottom-right",
  limit = 12,
  ...props
}: ToastProviderProps) {
  return (
    <Toast.Provider limit={limit} timeout={0} toastManager={toastManager} {...props}>
      {children}
      <Toasts position={position} />
    </Toast.Provider>
  );
}

function Toasts({ position }: { position: ToastPosition }) {
  const { toasts } = Toast.useToastManager<ThreadToastData>();
  const activeThreadRef = useActiveThreadRefFromRoute();
  const gt = useGT();
  const isTop = position.startsWith("top");
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [viewportHovered, setViewportHovered] = useState(false);

  const scopedSelection = selectVisibleToastsForViewport(
    toasts,
    (toast) => shouldRenderThreadScopedToast(toast.data, activeThreadRef),
    { expanded: pinnedExpanded },
  );
  const hasQueue = scopedSelection.allScoped.length > 1;
  const isQueueExpanded = hasQueue && pinnedExpanded;
  const visibleToastLayout = buildVisibleToastLayout(scopedSelection.visible);

  // Auto-collapse an expanded queue after 15s of inactivity when the pointer leaves the stack.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- auto-collapse timer for expanded notification stack
  useEffect(() => {
    if (!isQueueExpanded || viewportHovered) return;
    if (typeof window === "undefined") return;
    const timerId = window.setTimeout(() => {
      setPinnedExpanded(false);
    }, TOAST_EXPANDED_AUTO_COLLAPSE_MS);
    return () => {
      window.clearTimeout(timerId);
    };
  }, [isQueueExpanded, viewportHovered]);

  const handleDismissAll = () => {
    setPinnedExpanded(false);
    for (const toast of scopedSelection.allScoped) {
      handleToastDismissClick(toastManager, toast.id, toast.data?.onClose);
    }
  };

  return (
    <Toast.Portal data-slot="toast-portal">
      <Toast.Viewport
        aria-label={gt("Notifications", { $context: "screen reader name of the toast area" })}
        className={cn(
          "fixed z-100 mx-auto flex w-[calc(100%-var(--toast-inset)*2)] max-w-96 [--toast-header-offset:var(--workspace-topbar-height)] [--toast-inset:--spacing(4)]",
          "data-[position*=top]:top-[calc(var(--toast-inset)+var(--toast-header-offset))]",
          "data-[position*=bottom]:bottom-[calc(var(--pmx-status-bar-height,20px)+12px)]",
          "data-[position*=left]:left-(--toast-inset)",
          "data-[position*=right]:right-(--toast-inset)",
          "data-[position*=center]:-translate-x-1/2 data-[position*=center]:left-1/2",
        )}
        data-position={position}
        data-queue-expanded={isQueueExpanded ? "true" : "false"}
        data-slot="toast-viewport"
        onMouseEnter={() => setViewportHovered(true)}
        onMouseLeave={() => setViewportHovered(false)}
        style={
          {
            "--toast-frontmost-height": `${visibleToastLayout.frontmostHeight}px`,
          } as CSSProperties
        }
      >
        {hasQueue ? (
          <div
            data-testid="toast-queue-toolbar"
            className={cn(
              "pointer-events-auto absolute right-0 z-[10000] flex items-center gap-1.5",
              isTop ? "-top-8" : "bottom-full mb-2",
            )}
          >
            <button
              type="button"
              data-testid="toast-queue-toggle"
              aria-expanded={isQueueExpanded}
              onClick={() => setPinnedExpanded(!isQueueExpanded)}
              className="dropdown-glass inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/75 px-2.5 py-1 text-2xs font-medium text-foreground shadow-sm motion-press hover:bg-foreground/[0.08] active:scale-[0.96]"
            >
              <LayersIcon className="size-3 text-primary" aria-hidden="true" />
              <span>
                {isQueueExpanded
                  ? gt("Collapse queue")
                  : gt("+{count} queued · Click to expand", {
                      count: scopedSelection.allScoped.length - 1,
                    })}
              </span>
            </button>
            {isQueueExpanded ? (
              <button
                type="button"
                data-testid="toast-queue-clear-all"
                onClick={handleDismissAll}
                className="dropdown-glass inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/75 px-2 py-1 text-2xs font-medium text-muted-foreground shadow-sm motion-press hover:bg-foreground/[0.08] hover:text-foreground active:scale-[0.96]"
              >
                {gt("Clear all")}
              </button>
            ) : null}
          </div>
        ) : null}

        {visibleToastLayout.items.map(({ toast, visibleIndex, offsetY }) => {
          const hideCollapsedContent =
            !isQueueExpanded &&
            shouldHideCollapsedToastContent(visibleIndex, visibleToastLayout.items.length);

          return (
            <ToastCardItem
              hasQueue={hasQueue}
              hideCollapsedContent={hideCollapsedContent}
              isQueueExpanded={isQueueExpanded}
              isTop={isTop}
              key={toast.id}
              offsetY={offsetY}
              onExpandQueue={() => setPinnedExpanded(true)}
              position={position}
              toast={toast}
              visibleIndex={visibleIndex}
            />
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

function AnchoredToastProvider({ children, ...props }: Toast.Provider.Props) {
  return (
    <Toast.Provider toastManager={anchoredToastManager} {...props}>
      {children}
      <AnchoredToasts />
    </Toast.Provider>
  );
}

function AnchoredToasts() {
  const { toasts } = Toast.useToastManager<ThreadToastData>();
  const activeThreadRef = useActiveThreadRefFromRoute();
  const gt = useGT();

  return (
    <Toast.Portal data-slot="toast-portal-anchored">
      <Toast.Viewport
        aria-label={undefined}
        className="outline-none"
        data-slot="toast-viewport-anchored"
        role={undefined}
      >
        {toasts
          .filter((toast) => shouldRenderThreadScopedToast(toast.data, activeThreadRef))
          .map((toast) => {
            const tooltipStyle = toast.data?.tooltipStyle ?? false;
            const positionerProps = toast.positionerProps;
            const bodyDescriptor = deriveToastBodyDescriptor(toast);
            const { stackedActionLayout, inlineContentEndPad } = bodyDescriptor;

            if (!positionerProps?.anchor) {
              return null;
            }

            return (
              <Toast.Positioner
                className="z-100 max-w-[min(--spacing(64),var(--available-width))]"
                data-slot="toast-positioner"
                key={toast.id}
                sideOffset={positionerProps.sideOffset ?? 4}
                toast={toast}
              >
                <Toast.Root
                  className={cn(
                    "dropdown-glass relative overflow-visible text-balance text-popover-foreground text-xs shadow-glass-pop dark:shadow-glass-pop-dark motion-popover origin-(--transform-origin) data-ending-style:scale-98 data-starting-style:scale-95 data-ending-style:opacity-0 data-starting-style:opacity-0",
                    tooltipStyle ? "rounded-md" : "rounded-lg",
                  )}
                  data-slot="toast-popup"
                  toast={toast}
                >
                  {tooltipStyle ? (
                    <Toast.Content className="pointer-events-auto px-2 py-1">
                      <Toast.Title data-slot="toast-title" />
                    </Toast.Content>
                  ) : (
                    <>
                      <div className={toastCornerDismissClass}>
                        <button
                          aria-label={gt("Dismiss notification")}
                          className={toastCornerOrbClass}
                          data-slot="toast-close"
                          onClick={() =>
                            handleToastDismissClick(
                              anchoredToastManager,
                              toast.id,
                              toast.data?.onClose,
                            )
                          }
                          type="button"
                        >
                          <XIcon className="size-3" strokeWidth={2.25} />
                        </button>
                      </div>
                      <Toast.Content
                        className={cn(
                          "pointer-events-auto min-h-0 overflow-y-visible pl-3.5 text-sm [overflow-x:clip]",
                          stackedActionLayout
                            ? "flex flex-col gap-2 py-2.5 pr-3.5"
                            : cn(
                                "py-3",
                                "flex items-center justify-between gap-1.5",
                                inlineContentEndPad,
                              ),
                        )}
                      >
                        <ToastBodyContent
                          {...bodyDescriptor}
                          actionProps={toast.actionProps}
                          toastData={toast.data}
                          toastDescription={toast.description}
                          toastType={toast.type}
                        />
                      </Toast.Content>
                    </>
                  )}
                </Toast.Root>
              </Toast.Positioner>
            );
          })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

export { stackedThreadToast } from "./toastHelpers";
export type { StackedThreadToastOptions } from "./toastHelpers";

export {
  ToastProvider,
  type ToastPosition,
  toastManager,
  AnchoredToastProvider,
  anchoredToastManager,
};
