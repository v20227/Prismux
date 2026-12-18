import type { ModelSelection, ProviderInstanceId, RuntimeMode } from "@prismux/core-contracts";
import { createModelSelection } from "@prismux/core-shared/model";
import { isRuntimeModeWithinCeiling } from "@prismux/core-shared/permissionPolicy";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  LockIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { type ComponentProps, memo, useId, useRef } from "react";

import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { cn } from "~/lib/utils";
import { Menu, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import { ComposerPrimaryActions } from "./ComposerPrimaryActions";
import { resolveModelPickerSelectedModel } from "./ModelPickerContent";
import { ProviderModelPicker } from "./ProviderModelPicker";
import {
  isFullAccessRuntimeMode,
  resolveRuntimeModeOption,
  runtimeModeConfig,
} from "./runtimeModeConfig";
import { useComposerMenuState } from "./useComposerMenuState";

export interface ChiefWorkspaceExclusiveMode {
  readonly secretaryName: string;
}

export function formatChiefExclusiveModeTitle(secretaryName: string): string {
  const clean = secretaryName.trim() || "主秘书";
  return `${clean} · 智行护航`;
}

/**
 * Dedicated Chief Secretary permission popover card (completely independent from
 * regular project workspaces' 3 generic permission radio options).
 */
export function ChiefExclusivePermissionsCard(props: { readonly secretaryName: string }) {
  const modeTitle = formatChiefExclusiveModeTitle(props.secretaryName);
  return (
    <div
      data-chief-exclusive-permissions="true"
      className="flex w-full min-w-72 flex-col gap-2 p-2"
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="font-medium text-[11px] text-muted-foreground">
          主秘书专属权限 · 独立于普通项目
        </span>
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-medium text-[10px] text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-300">
          <span className="size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
          已启用
        </span>
      </div>

      <div className="rounded-xl border border-emerald-500/28 bg-emerald-500/[0.07] px-3 py-2.5 dark:border-emerald-400/24 dark:bg-emerald-400/[0.08]">
        <div className="flex items-center gap-2 text-emerald-700 text-sm font-semibold dark:text-emerald-300">
          <ShieldCheckIcon aria-hidden="true" className="size-4 shrink-0" />
          <span className="truncate">{modeTitle}</span>
        </div>
        <p className="mt-1 text-muted-foreground text-xs leading-relaxed">
          有界完全访问：常规事务顺畅直行，仅极度高危操作自动暂停并向主人 QQ 推送审批。
        </p>
      </div>

      <div className="flex flex-col gap-1.5 px-0.5 pt-0.5">
        <div className="flex items-start gap-2 rounded-lg bg-foreground/[0.03] px-2.5 py-2 dark:bg-white/[0.03]">
          <CheckCircle2Icon
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
          />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-foreground text-xs">日常免打扰直行</div>
            <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              读写代码、系统状态查询、构建测试、清理本地缓存与派发子代理编排全部自动放行。
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2 rounded-lg bg-amber-500/[0.06] px-2.5 py-2 dark:bg-amber-400/[0.07]">
          <ShieldAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
          />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-amber-700 text-xs dark:text-amber-300">
              仅极度高危拦截并推送 QQ 审批
            </div>
            <div className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
              不可逆磁盘/系统破坏、递归强删非缓存目录、Git 强推/硬重置、清库
              SQL、公开发布或篡改核心凭据。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export type RuntimeModeOption = {
  mode: RuntimeMode;
  disabledReason?: string;
} & (typeof runtimeModeConfig)[RuntimeMode];
export const ComposerFooterModeControls = memo(function ComposerFooterModeControls(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  size?: "sm" | "xs";
  hidden?: boolean;
  /** How the permissions trigger shows: Orca's default is icon + chevron (`icon`). */
  accessDisplay?: "label" | "icon" | "hidden";
  /** Draw the icon in the label color, not muted (the mode differs from the user's default). */
  emphasized?: boolean;
  /** Locks permissions to read-only inside legacy locked BTW surfaces (uses theme accent, never hardcoded sky). */
  readOnlyBtwLock?: boolean;
  /** Parent thread permission ceiling for BTW side chats (inherits parent mode and forbids escalation above it). */
  btwModeCeiling?: RuntimeMode | undefined;
  /** Chief Secretary workspace exclusive bounded-autonomy mode (replaces generic 3-mode menu). */
  chiefWorkspaceMode?: ChiefWorkspaceExclusiveMode | undefined;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const size = props.size ?? "sm";
  const accessDisplay = props.accessDisplay ?? "icon";
  const composerFloatingLayerProps = useComposerMenuProps();
  const [open, setOpen] = useComposerMenuState(props.hidden);
  const permissionsChipRef = useRef<HTMLButtonElement>(null);

  if (props.readOnlyBtwLock) {
    if (accessDisplay === "hidden") return null;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              role="status"
              data-btw-readonly-lock="true"
              data-permission-mode="approval-required"
              aria-label="旁路只读模式已锁定"
              style={{
                borderColor:
                  "var(--pmx-accent-border, color-mix(in srgb, var(--pmx-accent, var(--primary)) 32%, transparent))",
                backgroundColor:
                  "var(--pmx-accent-soft, color-mix(in srgb, var(--pmx-accent, var(--primary)) 12%, transparent))",
                color: "var(--pmx-accent-text, var(--pmx-accent, var(--primary)))",
              }}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full border select-none",
                size === "xs" ? "h-5.5 px-1.5 text-3xs" : "h-6 px-2 text-2xs",
                "font-medium leading-none",
              )}
            >
              <LockIcon aria-hidden="true" className="size-3 shrink-0" />
              <span>只读</span>
            </span>
          }
        />
        <TooltipPopup side="top">
          旁路提问（BTW）当前处于只读安全模式（approval-required），仅允许只读查看与检索。
        </TooltipPopup>
      </Tooltip>
    );
  }

  if (props.chiefWorkspaceMode) {
    if (accessDisplay === "hidden") return null;
    const modeTitle = formatChiefExclusiveModeTitle(props.chiefWorkspaceMode.secretaryName);
    const chiefTooltip = `${modeTitle}（主秘书专属）：常规操作自动直行，仅极度高危操作暂停并同步推送 QQ 审批。`;
    return (
      <Menu
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(isOpen) =>
          focusRequestedPermission(isOpen, permissionsChipRef.current)
        }
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <MenuTrigger
                render={
                  <ComposerControl
                    ref={permissionsChipRef}
                    data-composer-shortcut="composer.mode"
                    data-composer-permission-shield="true"
                    data-chief-exclusive-mode="true"
                    data-permission-mode="full-access"
                    size={size}
                    className="gap-1 px-1.5 text-emerald-600 hover:bg-emerald-500/12 hover:text-emerald-700 data-popup-open:bg-emerald-500/14 dark:text-emerald-400 dark:hover:text-emerald-300"
                    aria-label={modeTitle}
                  />
                }
              />
            }
          >
            <ComposerControlIcon
              icon={ShieldCheckIcon}
              size={size}
              className="text-emerald-600 dark:text-emerald-400"
            />
            <span
              data-composer-control-label
              className={cn(
                accessDisplay === "icon" ? "sr-only" : "text-xs font-medium",
                "text-emerald-700 dark:text-emerald-300",
              )}
            >
              {modeTitle}
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              data-composer-control-chevron
              className="size-3 opacity-70"
            />
          </TooltipTrigger>
          <TooltipPopup side="top">{chiefTooltip}</TooltipPopup>
        </Tooltip>
        <MenuPopup
          side="top"
          align="start"
          className="w-[min(21rem,calc(100vw-1.5rem))] p-0.5"
          {...composerFloatingLayerProps}
        >
          <ChiefExclusivePermissionsCard secretaryName={props.chiefWorkspaceMode.secretaryName} />
        </MenuPopup>
      </Menu>
    );
  }
  const effectiveRuntimeModeOptions: ReadonlyArray<RuntimeModeOption> = props.btwModeCeiling
    ? props.runtimeModeOptions.map((option) =>
        option.disabledReason !== undefined ||
        isRuntimeModeWithinCeiling(option.mode, props.btwModeCeiling!)
          ? option
          : {
              ...option,
              disabledReason: gt("Cannot exceed the main thread's current permission ceiling."),
            },
      )
    : props.runtimeModeOptions;
  const runtimeModeOption =
    effectiveRuntimeModeOptions.find((option) => option.mode === props.runtimeMode) ??
    resolveRuntimeModeOption("approval-required", messages);
  const RuntimeModeIcon = runtimeModeOption.icon;
  const fullAccess = isFullAccessRuntimeMode(props.runtimeMode);
  const isBtwMode = props.btwModeCeiling !== undefined;
  const permissionsTooltip = isBtwMode
    ? gt("BTW Permissions (inherited from main thread): {mode}. {description}", {
        mode: runtimeModeOption.label,
        description: runtimeModeOption.description,
      })
    : gt("Permissions: {mode}. {description}", {
        mode: runtimeModeOption.label,
        description: runtimeModeOption.description,
      });
  const permissionsChip = (
    <Menu
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) =>
        focusRequestedPermission(isOpen, permissionsChipRef.current)
      }
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <MenuTrigger
              render={
                <ComposerControl
                  ref={permissionsChipRef}
                  data-composer-shortcut="composer.mode"
                  data-composer-permission-shield="true"
                  data-permission-mode={props.runtimeMode}
                  data-btw-permission-control={isBtwMode ? "true" : undefined}
                  data-btw-permission-ceiling={props.btwModeCeiling}
                  size={size}
                  style={
                    isBtwMode && !fullAccess
                      ? {
                          borderColor:
                            "var(--pmx-accent-border, color-mix(in srgb, var(--pmx-accent, var(--primary)) 32%, transparent))",
                          backgroundColor:
                            "var(--pmx-accent-soft, color-mix(in srgb, var(--pmx-accent, var(--primary)) 12%, transparent))",
                          color: "var(--pmx-accent-text, var(--pmx-accent, var(--primary)))",
                        }
                      : undefined
                  }
                  className={cn(
                    "gap-1 px-1.5 data-popup-open:bg-accent",
                    fullAccess
                      ? "text-amber-600 hover:bg-amber-500/12 hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300"
                      : isBtwMode
                        ? "rounded-full border px-2 font-medium"
                        : "text-muted-foreground hover:text-foreground",
                  )}
                  aria-label={gt("Permissions: {mode}", { mode: runtimeModeOption.label })}
                />
              }
            />
          }
        >
          <ComposerControlIcon
            icon={RuntimeModeIcon}
            size={size}
            className={cn(
              fullAccess
                ? "text-amber-600 dark:text-amber-400"
                : props.emphasized
                  ? "text-current"
                  : undefined,
            )}
          />
          <span
            data-composer-control-label
            className={cn(
              accessDisplay === "icon" ? "sr-only" : "text-xs font-medium",
              fullAccess && "text-amber-600 dark:text-amber-400",
            )}
          >
            {runtimeModeOption.label}
          </span>
          <ChevronDownIcon
            aria-hidden="true"
            data-composer-control-chevron
            className="size-3 opacity-70"
          />
        </TooltipTrigger>
        <TooltipPopup side="top">{permissionsTooltip}</TooltipPopup>
      </Tooltip>
      <MenuPopup
        side="top"
        align="start"
        className="w-[min(19.5rem,calc(100vw-1.5rem))] p-1"
        {...composerFloatingLayerProps}
      >
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={effectiveRuntimeModeOptions}
          onRuntimeModeChange={props.onRuntimeModeChange}
        />
      </MenuPopup>
    </Menu>
  );

  return accessDisplay === "hidden" ? null : permissionsChip;
});

/**
 * Orca-aligned 4-tier vertical permission mode radio list:
 * left selection dot + mode icon + bold title + muted description, with amber highlight for Full access.
 * Each row is a real menuitemradio for full keyboard navigation (Up/Down and Left/Right).
 */
export function ComposerPermissionsSection(props: {
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const descriptionId = useId();
  return (
    <div data-composer-permissions className="flex w-full min-w-68 flex-col gap-0.5 py-0.5">
      <div className="px-2.5 pt-1 pb-1 font-medium text-muted-foreground text-xs">
        <T>Permissions</T>
      </div>
      <MenuPrimitive.RadioGroup
        aria-label={gt("Permissions")}
        value={props.runtimeMode}
        onValueChange={(value: RuntimeMode) => {
          if (value !== props.runtimeMode) props.onRuntimeModeChange(value);
        }}
        className="flex flex-col gap-0.5"
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const items = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
          );
          const index = items.findIndex((item) => item === document.activeElement);
          const next = items[index + (event.key === "ArrowRight" ? 1 : -1)];
          if (index < 0 || !next) return;
          event.preventDefault();
          event.stopPropagation();
          next.focus();
        }}
      >
        {props.runtimeModeOptions.map((option) => {
          const OptionIcon = option.icon;
          const selected = option.mode === props.runtimeMode;
          const fullAccess = isFullAccessRuntimeMode(option.mode);
          const descriptionText = option.disabledReason ?? option.description;
          return (
            <MenuPrimitive.RadioItem
              key={option.mode}
              value={option.mode}
              disabled={option.disabledReason !== undefined}
              label={option.label}
              aria-label={option.label}
              aria-describedby={`${descriptionId}-${option.mode}`}
              closeOnClick
              data-permission-option={option.mode}
              className={cn(
                "group/perm flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-2 text-left outline-none transition-colors",
                "hover:bg-accent/80 data-highlighted:bg-accent/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                "data-disabled:cursor-not-allowed data-disabled:opacity-45",
                selected && "bg-accent/55",
              )}
            >
              {/* Left selection indicator dot matching Orca Figure 2 */}
              <span
                aria-hidden="true"
                className="mt-1.5 flex size-3 shrink-0 items-center justify-center"
              >
                <span
                  className={cn(
                    "size-1.5 rounded-full transition-opacity",
                    selected
                      ? fullAccess
                        ? "bg-amber-600 opacity-100 dark:bg-amber-400"
                        : "bg-foreground opacity-100"
                      : "opacity-0",
                  )}
                />
              </span>
              <div className="min-w-0 flex-1">
                <div
                  className={cn(
                    "flex items-center gap-1.5 text-sm leading-5 font-semibold",
                    fullAccess ? "text-amber-700 dark:text-amber-400" : "text-foreground",
                  )}
                >
                  <OptionIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="truncate">{option.label}</span>
                </div>
                <div
                  id={`${descriptionId}-${option.mode}`}
                  className="mt-0.5 text-xs leading-4 font-normal text-muted-foreground"
                >
                  {descriptionText}
                </div>
              </div>
            </MenuPrimitive.RadioItem>
          );
        })}
      </MenuPrimitive.RadioGroup>
    </div>
  );
}

export const ComposerFooterPrimaryActions = memo(function ComposerFooterPrimaryActions(props: {
  children?: React.ReactNode;
  compact: boolean;
  canOperateThread: boolean;
  isPreparingWorktree: boolean;
  pendingAction: {
    questionIndex: number;
    isLastQuestion: boolean;
    canAdvance: boolean;
    isResponding: boolean;
    isComplete: boolean;
  } | null;
  hidePendingActionButtons?: boolean;
  isRunning: boolean;
  canInterrupt: boolean;
  runId: string | null;
  followUpBehavior: "queue" | "steer";
  canSteer: boolean;
  sendShortcutLabel?: string | null;
  alternateShortcutLabel: string | null;
  stopShortcutLabel?: string | null;
  escStopArmed?: boolean;
  queuedCount?: number;
  voiceInputActive?: boolean;
  isSendBusy: boolean;
  isSendHeld?: boolean;
  sendDisabledReason: string | null;
  isEnvironmentUnavailable: boolean;
  hasSendableContent: boolean;
  canResume: boolean;
  preserveComposerFocusOnPointerDown?: boolean;
  isEditingQueuedMessage: boolean;
  onSubmitMessage: React.MouseEventHandler<HTMLButtonElement>;
  onAlternateSubmitMessage?: React.MouseEventHandler<HTMLButtonElement> | undefined;
  onSteerQueuedMessages?: (() => void) | undefined;
  onResume: () => void;
  onPreviousPendingQuestion: () => void;
  onInterrupt: () => void;
  compactBeforeSendTokens: number | null;
  hideCompactToggle: boolean;
  keepFullHistory: boolean;
  onToggleKeepFullHistory: () => void;
}) {
  return (
    <>
      <ComposerPrimaryActions
        compact={props.compact}
        canOperateThread={props.canOperateThread}
        pendingAction={props.pendingAction}
        hidePendingActionButtons={props.hidePendingActionButtons ?? false}
        isRunning={props.isRunning}
        canInterrupt={props.canInterrupt}
        runId={props.runId}
        followUpBehavior={props.followUpBehavior}
        canSteer={props.canSteer}
        sendShortcutLabel={props.sendShortcutLabel ?? null}
        alternateShortcutLabel={props.alternateShortcutLabel}
        stopShortcutLabel={props.stopShortcutLabel ?? null}
        escStopArmed={props.escStopArmed ?? false}
        queuedCount={props.queuedCount ?? 0}
        voiceInputActive={props.voiceInputActive ?? false}
        isSendBusy={props.isSendBusy}
        isSendHeld={props.isSendHeld ?? false}
        sendDisabledReason={props.sendDisabledReason}
        isEnvironmentUnavailable={props.isEnvironmentUnavailable}
        isPreparingWorktree={props.isPreparingWorktree}
        hasSendableContent={props.hasSendableContent}
        canResume={props.canResume}
        preserveComposerFocusOnPointerDown={props.preserveComposerFocusOnPointerDown ?? false}
        isEditingQueuedMessage={props.isEditingQueuedMessage}
        onSubmitMessage={props.onSubmitMessage}
        onAlternateSubmitMessage={props.onAlternateSubmitMessage}
        onSteerQueuedMessages={props.onSteerQueuedMessages}
        onResume={props.onResume}
        onPreviousPendingQuestion={props.onPreviousPendingQuestion}
        onInterrupt={props.onInterrupt}
        compactBeforeSendTokens={props.compactBeforeSendTokens}
        hideCompactToggle={props.hideCompactToggle}
        keepFullHistory={props.keepFullHistory}
        onToggleKeepFullHistory={props.onToggleKeepFullHistory}
      >
        {props.children}
      </ComposerPrimaryActions>
    </>
  );
});

/**
 * The composer's model picker. It owns the single- and multi-model selection
 * handlers so they are cached against the selection state, not rebuilt on
 * every ChatComposer render.
 */
export function ComposerModelPicker({
  multipleModelsEnabled,
  multipleModelSelections,
  onMultipleModelSelectionsChange,
  selectedModelSelection,
  onProviderModelSelect,
  ...pickerProps
}: Omit<
  ComponentProps<typeof ProviderModelPicker>,
  "selectedModels" | "onToggleModel" | "onInstanceModelChange"
> & {
  readonly multipleModelsEnabled: boolean;
  readonly multipleModelSelections: ReadonlyArray<ModelSelection> | null;
  readonly onMultipleModelSelectionsChange: (
    selections: ReadonlyArray<ModelSelection> | null,
  ) => void;
  readonly selectedModelSelection: ModelSelection;
  readonly onProviderModelSelect: (
    instanceId: ProviderInstanceId,
    model: string,
    options?: { focusComposer?: boolean },
  ) => void;
}) {
  const { instanceEntries, modelOptionsByInstance } = pickerProps;
  const toggleModel = (instanceId: ProviderInstanceId, model: string) => {
    const current = multipleModelSelections ?? [selectedModelSelection];
    const matchesModel = (selection: ModelSelection) => {
      if (selection.instanceId !== instanceId) return false;
      const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
      const resolvedModel = resolveModelPickerSelectedModel({
        driverKind: entry?.driverKind,
        model: selection.model,
        options: modelOptionsByInstance?.get(selection.instanceId) ?? [],
      });
      return (resolvedModel?.slug ?? selection.model) === model;
    };
    const exists = current.some(matchesModel);
    const next = exists
      ? current.filter((selection) => !matchesModel(selection))
      : [...current, createModelSelection(instanceId, model)];
    if (next.length > 1) {
      onMultipleModelSelectionsChange(next);
    } else {
      onMultipleModelSelectionsChange(null);
      const remaining = next[0] ?? selectedModelSelection;
      onProviderModelSelect(remaining.instanceId, remaining.model, {
        focusComposer: false,
      });
    }
  };
  return (
    <ProviderModelPicker
      {...pickerProps}
      {...(multipleModelsEnabled
        ? {
            ...(multipleModelSelections !== null
              ? { selectedModels: multipleModelSelections }
              : {}),
            onToggleModel: toggleModel,
          }
        : {})}
      onInstanceModelChange={(instanceId, model) => {
        onMultipleModelSelectionsChange(null);
        onProviderModelSelect(instanceId, model);
      }}
    />
  );
}
