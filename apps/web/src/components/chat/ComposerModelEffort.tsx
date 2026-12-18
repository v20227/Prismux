import {
  DEFAULT_REASONING_SLIDER_CONFIG,
  PrismuxReasoningEffortSlider,
  formatEffortLabel,
  normalizeReasoningSliderConfig,
  preloadReasoningRunnerSprites,
  type ReasoningEffortLocale,
  type ReasoningEffortOption,
  type ReasoningRunnerPreference,
} from "@prismux/appearance";
import {
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
  isReasoningControl,
  selectableProviderOptionChoices,
} from "@prismux/client-runtime/model-traits";
import type { ProviderOptionDescriptor, RuntimeMode } from "@prismux/core-contracts";
import type { EffortDisplay } from "@prismux/core-contracts/settings";
import {
  buildCodexSpeedTierSelectionUpdate,
  getFastModeDescriptor,
  getProviderOptionCurrentLabel,
  isFastModeActive,
  isFastServiceTierChoice,
  isUltrafastServiceTierChoice,
} from "@prismux/core-shared/model";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { CheckIcon, ChevronRightIcon, ChevronUpIcon, WorkflowIcon, ZapIcon } from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  use,
  useEffect,
  useRef,
  useState,
} from "react";

import { m, type MessageResolver } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { AgentBrandLogo } from "~/prismux/agentBrand";
import {
  useOptionalPrismuxActions,
  useOptionalPrismuxReasoningSlider,
} from "~/prismux/PrismuxRuntimeProvider";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { ComposerControlSize } from "./ComposerControl";
import { ComposerPermissionsSection, type RuntimeModeOption } from "./ComposerFooterControls";
import { composerFloatingLayerProps, focusCheckedPermission } from "./composerEventScope";
import { EffortGlyph, FastBolt, resolveEffortGlyph } from "./EffortGlyph";
import { DockedPickerContext, type DockedPickerContextValue } from "./ProviderModelPicker";
import {
  countConfiguredCustomEffortTiers,
  CUSTOM_EFFORT_TIER_META,
  CUSTOM_EFFORT_TIERS,
  useCustomEffortGroupConfig,
  type CustomEffortTierId,
} from "./customEffortGroupStore";
import {
  SHORT_EFFORT_TICK_LABELS,
  filterConcreteReasoningChoices,
  formatEffortTickLabel,
  formatPickerBadgeModelCodeName,
  resolveConcreteReasoningValue,
  resolveEffortSemanticColors,
  resolveModelRowBrandId,
  resolveTelemetryLabelSizeClass,
} from "./ProviderModelPicker.logic";

export { SHORT_EFFORT_TICK_LABELS, formatEffortTickLabel };
import {
  getTraitsSectionVisibility,
  type TraitsSelectionInput,
  ULTRATHINK_IN_BODY_NOTE,
  useTraitsSelection,
} from "./TraitsPicker";

type SelectDescriptor = Extract<ProviderOptionDescriptor, { type: "select" }>;
type BooleanDescriptor = Extract<ProviderOptionDescriptor, { type: "boolean" }>;

/** Service tiers, Claude's Fast mode, and Ultracode sit in the footer, not the column. */
function splitSpeed(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const speedSelect = selects.find((descriptor) => descriptor.id === "serviceTier") ?? null;
  const fastToggle = toggles.find((descriptor) => descriptor.id === "fastMode") ?? null;
  const ultracodeToggle = toggles.find((descriptor) => descriptor.id === "ultracode") ?? null;
  return {
    speedSelect,
    fastToggle,
    ultracodeToggle,
    columnSelects: selects.filter((descriptor) => descriptor !== speedSelect),
    columnToggles: toggles.filter(
      (descriptor) => descriptor !== fastToggle && descriptor !== ultracodeToggle,
    ),
  };
}

type ColumnControl =
  | { kind: "select"; descriptor: SelectDescriptor }
  | { kind: "boolean"; descriptor: BooleanDescriptor };

/**
 * The column lists the model's reasoning levels under the header that names it. Other options,
 * such as an agent's session mode, sit below as one row each.
 */
function columnControls(
  selects: ReadonlyArray<SelectDescriptor>,
  toggles: ReadonlyArray<BooleanDescriptor>,
) {
  const { columnSelects, columnToggles } = splitSpeed(selects, toggles);
  const controls: ReadonlyArray<ColumnControl> = [
    ...columnSelects.map((descriptor) => ({ kind: "select" as const, descriptor })),
    ...columnToggles.map((descriptor) => ({ kind: "boolean" as const, descriptor })),
  ];
  const effort = controls.find((control) => isReasoningControl(control.descriptor)) ?? null;
  return { effort, others: controls.filter((control) => control !== effort) };
}

/**
 * What the model trigger shows after the model name: the effort word (or bars, per the
 * Appearance setting), a bolt for Fast, a workflow icon for Ultracode, and other traits such as a
 * context window.
 */
export function describeComposerEffort(
  traits: TraitsSelectionInput | null,
  effortDisplay: EffortDisplay,
  size: ComposerControlSize,
  resolve: MessageResolver = m,
  _locale?: string,
): { suffix: ReactNode; detail: string | null } {
  if (!traits) return { suffix: null, detail: null };
  const visibility = getTraitsSectionVisibility({ ...traits, resolve });
  if (!visibility.hasAnyControls) return { suffix: null, detail: null };
  const modelSelection =
    traits.instanceId && traits.model
      ? { instanceId: traits.instanceId, model: traits.model, options: traits.modelOptions ?? [] }
      : null;
  const primary = visibility.primarySelectDescriptor;
  const display = buildTraitsTriggerDisplay(
    {
      descriptors: visibility.descriptors,
      primarySelectDescriptorId: primary?.id ?? null,
      ultrathinkPromptControlled: visibility.ultrathinkPromptControlled,
      modelSelection,
      reportedModelSelection: traits.reportedModelSelection,
    },
    resolve,
  );
  // The same reasoning control the column lists, wherever the agent put it among its options.
  const rawReasoning =
    columnControls(visibility.selectDescriptors, visibility.booleanDescriptors).effort
      ?.descriptor ?? null;
  const rawReasoningChoices =
    rawReasoning?.type === "select" ? selectableProviderOptionChoices(rawReasoning) : [];
  const concreteReasoningChoices = filterConcreteReasoningChoices(rawReasoningChoices);
  const hadPhantomReasoningChoices = concreteReasoningChoices.length !== rawReasoningChoices.length;
  const reasoning =
    rawReasoning?.type === "select" && hadPhantomReasoningChoices
      ? { ...rawReasoning, options: concreteReasoningChoices }
      : rawReasoning;
  const ultrathink = visibility.ultrathinkPromptControlled && rawReasoning === primary;
  const rawCurrentReasoningValue =
    reasoning?.type === "select"
      ? ultrathink
        ? "ultrathink"
        : getDescriptorStringValue(
            rawReasoning as SelectDescriptor,
            modelSelection,
            traits.reportedModelSelection,
          )
      : null;
  const currentReasoningValue =
    reasoning?.type === "select" && !ultrathink
      ? resolveConcreteReasoningValue(
          concreteReasoningChoices,
          rawCurrentReasoningValue,
          hadPhantomReasoningChoices,
        )
      : rawCurrentReasoningValue;
  const glyph =
    reasoning?.type === "select" ? resolveEffortGlyph(reasoning, currentReasoningValue) : null;
  const fallbackUnobservedGlyph =
    !glyph && reasoning?.type === "select" && currentReasoningValue === null
      ? (() => {
          if (concreteReasoningChoices.length < 2) return null;
          const firstChoice = concreteReasoningChoices[0]!;
          const sample = resolveEffortGlyph(reasoning, firstChoice.id);
          return sample
            ? { count: sample.count, filled: 0, special: null, label: reasoning.label }
            : null;
        })()
      : null;
  const effectiveGlyph = glyph ?? fallbackUnobservedGlyph;
  // Reasoning effort labels always stay in canonical English (Minimal/Low/Medium/High/XHigh/Max/Ultracode)
  // so technical effort tiers remain unambiguous across locales.
  const canonicalEffortLabel = currentReasoningValue
    ? formatEffortLabel(currentReasoningValue)
    : null;
  const word = effectiveGlyph
    ? (effectiveGlyph.special ??
      (effortDisplay === "label" ? (canonicalEffortLabel ?? effectiveGlyph.label) : null))
    : !reasoning
      ? null
      : reasoning.type === "boolean"
        ? reasoning.currentValue === true
          ? resolve(msg("{option} On", { option: reasoning.label }))
          : resolve(msg("{option} Off", { option: reasoning.label }))
        : ultrathink
          ? "Ultrathink"
          : (canonicalEffortLabel ??
            getProviderOptionCurrentLabel(
              reasoning,
              modelSelection,
              traits.reportedModelSelection,
            ) ??
            (selectableProviderOptionChoices(reasoning).length > 0 ? reasoning.label : null));
  const fastModeState = isFastModeActive(
    visibility.caps,
    modelSelection,
    traits.reportedModelSelection,
  );
  const fast =
    fastModeState !== false ||
    display.speedLabel === "Fast" ||
    display.speedLabel === "Ultrafast" ||
    display.speedLabel === "Ultra Fast";
  const ultrafast =
    fastModeState === "ultrafast" ||
    display.speedLabel === "Ultrafast" ||
    display.speedLabel === "Ultra Fast";
  // Agent options such as modes live in the picker; the trigger adds only the context window.
  const contextWindow =
    visibility.contextWindowDescriptor &&
    getProviderOptionCurrentLabel(
      visibility.contextWindowDescriptor,
      modelSelection,
      traits.reportedModelSelection,
    );
  if (!word && !effectiveGlyph && !fast && !display.ultracode && !contextWindow)
    return { suffix: null, detail: display.label };
  return {
    detail: display.label || (word ?? effectiveGlyph?.label ?? null),
    suffix: (
      <span
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-muted-foreground group-hover/model-trigger:text-foreground group-data-pressed/model-trigger:text-foreground group-data-popup-open/model-trigger:text-foreground",
          // A word space after the model name: the regular trigger's gap is wider than one.
          size === "sm" && "-ms-0.5",
        )}
      >
        {word ? (
          <span data-composer-control-label className="max-w-24 truncate">
            {word}
          </span>
        ) : effectiveGlyph ? (
          <EffortGlyph count={effectiveGlyph.count} filled={effectiveGlyph.filled} size={size} />
        ) : null}
        {fast ? <FastBolt ultra={ultrafast} /> : null}
        {display.ultracode ? (
          <WorkflowIcon aria-hidden="true" data-composer-control-icon className="size-3" />
        ) : null}
        {contextWindow ? (
          <span
            // A label, so icon-only footers drop it; compacted rows drop it before the model.
            data-composer-control-label
            data-composer-secondary-trait
            className="max-w-24 truncate text-xs"
          >
            {contextWindow}
          </span>
        ) : null}
      </span>
    ),
  };
}

const COLUMN_ROW =
  "flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.09] focus-visible:bg-foreground/[0.09] disabled:cursor-not-allowed disabled:opacity-64";
const COLUMN_LABEL = "px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs";

function ColumnRow(props: {
  label: string;
  /** Shown on hover; the column is too narrow to print it under the label. */
  description?: string | undefined;
  selected: boolean;
  /** The column's one tab stop: the selected level, else the first when none shows as selected. */
  tabStop: boolean;
  isDefault?: boolean | undefined;
  disabled?: boolean;
  onPick: () => void;
}) {
  const gt = useGT();
  const rowProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.selected,
    disabled: props.disabled,
    "data-effort-row": true,
    // Focus lands on a level after a model pick, and a typed letter finds one by its label.
    "data-effort-level": props.label,
    // Up and Down move between rows.
    tabIndex: props.tabStop ? 0 : -1,
    className: COLUMN_ROW,
    onClick: props.onPick,
  } as const;
  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.selected ? (
        <>
          {props.isDefault ? (
            <span className="sr-only">
              {gt("Default", { $context: "marks the default option" })}
            </span>
          ) : null}
          <CheckIcon aria-hidden="true" className="size-3.5" />
        </>
      ) : props.isDefault ? (
        <span className="text-muted-foreground/70 text-xs">
          {gt("Default", { $context: "marks the default option" })}
        </span>
      ) : null}
    </>
  );
  if (!props.description) return <button {...rowProps}>{content}</button>;
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...rowProps} />}>{content}</TooltipTrigger>
      <TooltipPopup side="right" className="max-w-56">
        {props.description}
      </TooltipPopup>
    </Tooltip>
  );
}

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === "" ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  // An option's side menu is a React child here, but it moves through its own items.
  if (!event.currentTarget.contains(event.target as Node)) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-effort-row]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()),
      );
  if (!next) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: "nearest" });
}

function EffortLevels(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const { effort, others } = columnControls(traits.selectDescriptors, traits.booleanDescriptors);
  if (traits.modelIsUnavailable) {
    return (
      <>
        {traits.descriptors.map((descriptor) => {
          const value = traits.currentLabel(descriptor);
          return value ? (
            <div key={descriptor.id}>
              <div className={COLUMN_LABEL}>{descriptor.label}</div>
              <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">{value}</div>
            </div>
          ) : null;
        })}
      </>
    );
  }
  if (!effort && others.length === 0) return <NoEffortRow />;
  // Ultrathink in the prompt locks the levels; the first option then holds the tab stop.
  const locked =
    effort?.descriptor.id === traits.primarySelectDescriptor?.id && traits.ultrathinkInBodyText;
  return (
    <>
      {effort ? <EffortRows control={effort} traits={traits} locked={locked} /> : null}
      {others.length > 0 ? (
        <div
          className={cn("flex flex-col gap-0.5", effort && "mt-1 border-t border-border/70 pt-1")}
        >
          {others.map((control, index) =>
            control.kind === "boolean" ? (
              <OptionSwitchRow
                key={control.descriptor.id}
                descriptor={control.descriptor}
                traits={traits}
                tabStop={(!effort || locked) && index === 0}
              />
            ) : (
              <OptionMenuRow
                key={control.descriptor.id}
                descriptor={control.descriptor}
                traits={traits}
                tabStop={(!effort || locked) && index === 0}
              />
            ),
          )}
        </div>
      ) : null}
    </>
  );
}

type TraitsSelection = ReturnType<typeof useTraitsSelection>;

function EffortRows(props: { control: ColumnControl; traits: TraitsSelection; locked: boolean }) {
  const gt = useGT();
  const messages = useMessages();
  const { control, traits } = props;
  const { descriptor } = control;
  if (control.kind === "boolean") {
    return (
      <div role="radiogroup" aria-label={descriptor.label} className="flex flex-col gap-0.5">
        {([true, false] as const).map((value) => (
          <ColumnRow
            key={String(value)}
            label={
              value
                ? gt("On", { $context: "option state" })
                : gt("Off", { $context: "option state" })
            }
            selected={(control.descriptor.currentValue === true) === value}
            tabStop={(control.descriptor.currentValue === true) === value}
            onPick={() => traits.changeBoolean(descriptor.id, value)}
          />
        ))}
      </div>
    );
  }
  const { locked } = props;
  const rawChoices = selectableProviderOptionChoices(control.descriptor);
  const choices = filterConcreteReasoningChoices(rawChoices);
  const value = resolveConcreteReasoningValue(
    choices,
    traits.selectValue(control.descriptor),
    choices.length !== rawChoices.length,
  );
  // An "Ultrathink:" prefix selects a level the column does not offer.
  const shown = choices.some((option) => option.id === value);
  return (
    <div role="radiogroup" aria-label={descriptor.label} className="flex flex-col gap-0.5">
      {locked ? (
        <div className="px-2 pb-1.5 text-muted-foreground/80 text-xs">
          {messages(ULTRATHINK_IN_BODY_NOTE)}
        </div>
      ) : null}
      {choices.map((option, index) => (
        <ColumnRow
          key={option.id}
          label={option.label}
          selected={option.id === value}
          tabStop={shown ? option.id === value : index === 0}
          description={option.description}
          isDefault={option.isDefault}
          disabled={locked}
          onPick={() => traits.changeSelect(control.descriptor, option.id)}
        />
      ))}
    </div>
  );
}

const OPTION_ROW = cn(COLUMN_ROW, "h-auto py-1");

/** An option's name over its current value. */
function OptionRowText(props: { label: string; value: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-muted-foreground text-xs">{props.label}</span>
      <span className="truncate">{props.value}</span>
    </span>
  );
}

/**
 * One select besides reasoning, such as an agent's session mode. It names the current choice and
 * opens the rest beside the column, so any number of options leaves the levels in place.
 */
function OptionMenuRow(props: {
  descriptor: SelectDescriptor;
  traits: TraitsSelection;
  /** Holds the column's tab stop when the model has no levels. */
  tabStop: boolean;
}) {
  const gt = useGT();
  const { descriptor, traits } = props;
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  const choices = selectableProviderOptionChoices(descriptor);
  const value = traits.selectValue(descriptor);
  const current = choices.find((choice) => choice.id === value)?.label ?? "";
  return (
    <Menu
      open={open}
      // A modal menu would cover the picker, so the next click there would only close it.
      modal={false}
      onOpenChange={setOpen}
      onOpenChangeComplete={(isOpen) => {
        if (!isOpen) return;
        const checked = popupRef.current?.querySelector<HTMLElement>(
          '[role="menuitemradio"][aria-checked="true"]',
        );
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
      }}
    >
      {/* No hover opening: an opened menu takes focus, which would steal typing from search. */}
      <MenuTrigger
        render={
          <button
            type="button"
            data-effort-row
            tabIndex={props.tabStop ? 0 : -1}
            aria-label={`${descriptor.label}: ${current}`}
            className={cn(OPTION_ROW, "data-popup-open:bg-foreground/[0.09]")}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              setOpen(true);
            }}
          />
        }
      >
        <OptionRowText label={descriptor.label} value={current} />
        <ChevronRightIcon
          aria-hidden="true"
          className="-me-1 size-3.5 shrink-0 text-muted-foreground"
        />
      </MenuTrigger>
      <MenuPopup
        ref={popupRef}
        side="right"
        align="start"
        sideOffset={6}
        // A full-width column on phones leaves no room beside it, so fall below or above.
        collisionAvoidance={{ fallbackAxisSide: "end" }}
        className="max-w-72"
        data-model-picker-option-menu
        {...composerFloatingLayerProps}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }}
      >
        <MenuRadioGroup
          aria-label={descriptor.label}
          value={value}
          onValueChange={(next: string) => {
            if (next !== value) traits.changeSelect(descriptor, next);
          }}
        >
          {choices.map((choice) => (
            <MenuRadioItem key={choice.id} value={choice.id} closeOnClick>
              <span className="flex items-center gap-3">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{choice.label}</span>
                  {choice.description ? (
                    <span className="line-clamp-2 text-muted-foreground text-xs">
                      {choice.description}
                    </span>
                  ) : null}
                </span>
                {choice.isDefault ? (
                  <span className="text-muted-foreground/70 text-xs">
                    {gt("Default", { $context: "marks the default option" })}
                  </span>
                ) : null}
                <MenuRadioItemIndicator />
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** A two-state option toggles in place; a menu would add a click for nothing. */
function OptionSwitchRow(props: {
  descriptor: BooleanDescriptor;
  traits: TraitsSelection;
  tabStop: boolean;
}) {
  const gt = useGT();
  const { descriptor, traits } = props;
  const checked = descriptor.currentValue === true;
  return (
    <label className={cn(OPTION_ROW, "has-focus-visible:bg-foreground/[0.09]")}>
      <OptionRowText
        label={descriptor.label}
        value={
          checked ? gt("On", { $context: "option state" }) : gt("Off", { $context: "option state" })
        }
      />
      <Switch
        size="sm"
        checked={checked}
        onCheckedChange={(next) => traits.changeBoolean(descriptor.id, next)}
        aria-label={descriptor.label}
        data-effort-row
        tabIndex={props.tabStop ? 0 : -1}
      />
    </label>
  );
}

function NoEffortRow() {
  return (
    <div className="flex h-8 items-center px-2 text-muted-foreground text-sm">
      <T>No effort levels</T>
    </div>
  );
}

/** The model picker's effort column: the selected model's levels and its other options. */
export function ComposerEffortColumn(props: { traits: TraitsSelectionInput | null }) {
  const gt = useGT();
  const messages = useMessages();
  const picker = use(DockedPickerContext);
  const visibility = props.traits
    ? getTraitsSectionVisibility({ ...props.traits, resolve: messages })
    : null;
  const controls =
    props.traits && visibility
      ? columnControls(visibility.selectDescriptors, visibility.booleanDescriptors)
      : null;
  return (
    <>
      {/* Matches the search row's box, so one rule runs across the top of the popup. */}
      <div className="shrink-0 px-3 pt-2.5">
        <div className="flex h-8.25 -translate-y-px items-center gap-2 border-b border-border/70 pb-1.5 text-sm">
          <span className="text-muted-foreground">
            {controls?.effort?.descriptor.label ??
              (controls?.others.length
                ? gt("Options", { $context: "heading for model options" })
                : gt("Effort", { $context: "heading for reasoning effort levels" }))}
          </span>
          <span className="ms-auto min-w-0 truncate text-muted-foreground text-xs">
            {picker.modelLabel}
          </span>
        </div>
      </div>
      {/* pt-2.5 puts the first level on the same line as the first model. */}
      <div
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-2 pt-2.5 pb-1.5"
        // Capture, so Up and Down on an option row move rows instead of opening its menu.
        onKeyDownCapture={moveBetweenRows}
      >
        {props.traits ? <EffortLevels traits={props.traits} /> : <NoEffortRow />}
      </div>
    </>
  );
}

const FOOTER_SEGMENT =
  "flex h-6 cursor-pointer items-center justify-center gap-1 px-2 text-muted-foreground text-xs outline-none first:rounded-l-md last:rounded-r-md hover:text-foreground data-checked:bg-input/72 data-checked:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function SpeedSegment(props: {
  checked: boolean;
  label: string;
  /** The untranslated speed name that picks the bolt, when `label` is translated. */
  speed?: string;
  description?: string | undefined;
  onPick: () => void;
}) {
  const speed = props.speed ?? props.label;
  const buttonProps = {
    type: "button",
    role: "radio",
    "aria-checked": props.checked,
    "data-checked": props.checked || undefined,
    className: FOOTER_SEGMENT,
    onClick: props.onPick,
  } as const;
  const content = (
    <>
      {speed === "Fast" ||
      speed === "Fast Mode" ||
      speed === "Ultrafast" ||
      speed === "Ultra Fast" ? (
        <FastBolt ultra={speed === "Ultrafast" || speed === "Ultra Fast"} />
      ) : null}
      {props.label}
    </>
  );
  if (!props.description) return <button {...buttonProps}>{content}</button>;
  return (
    <Tooltip>
      <TooltipTrigger render={<button {...buttonProps} />}>{content}</TooltipTrigger>
      <TooltipPopup side="top">{props.description}</TooltipPopup>
    </Tooltip>
  );
}

const ENGLISH_MODE_LABELS = {
  fastMode: "Fast Mode",
  fast: "Fast",
  ultraFast: "Ultra Fast",
  ultracode: "Ultracode",
  off: "Off",
  on: "On",
} as const;

function SpeedControl(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const { speedSelect, fastToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  if (traits.modelIsUnavailable) return null;

  if (props.traits.provider === "claudeAgent") {
    if (!fastToggle) return null;
    const active = fastToggle.currentValue === true;
    return (
      <div className="flex rounded-lg bg-input/40 p-0.5">
        <button
          type="button"
          aria-pressed={active}
          data-checked={active || undefined}
          className={FOOTER_SEGMENT}
          onClick={() => traits.changeBoolean(fastToggle.id, !active)}
        >
          <FastBolt ultra={false} />
          {ENGLISH_MODE_LABELS.fastMode}
        </button>
      </div>
    );
  }

  if (props.traits.provider === "codex" && speedSelect) {
    const fastModeControl = getFastModeDescriptor(traits.caps, props.traits.modelOptions);
    if (!fastModeControl || fastModeControl.kind !== "serviceTier") return null;
    const { fastChoice, ultrafastChoice } = fastModeControl;
    if (!fastChoice && !ultrafastChoice) return null;
    const currentValue = traits.selectValue(speedSelect);
    const fastActive =
      fastChoice !== null &&
      (currentValue === fastChoice.id || isFastServiceTierChoice({ id: currentValue, label: "" }));
    const ultrafastActive =
      ultrafastChoice !== null &&
      (currentValue === ultrafastChoice.id ||
        isUltrafastServiceTierChoice({ id: currentValue, label: "" }));
    return (
      <div
        role="group"
        aria-label={speedSelect.label}
        className="flex rounded-lg bg-input/40 p-0.5"
      >
        {fastChoice ? (
          <SpeedSegment
            checked={fastActive}
            speed="Fast"
            label={ENGLISH_MODE_LABELS.fast}
            description={fastChoice.description}
            onPick={() => {
              const update = buildCodexSpeedTierSelectionUpdate(
                traits.caps,
                fastActive ? "default" : "fast",
              );
              traits.changeSelect(speedSelect, String(update.value));
            }}
          />
        ) : null}
        {ultrafastChoice ? (
          <SpeedSegment
            checked={ultrafastActive}
            speed="Ultra Fast"
            label={ENGLISH_MODE_LABELS.ultraFast}
            description={ultrafastChoice.description}
            onPick={() => {
              const update = buildCodexSpeedTierSelectionUpdate(
                traits.caps,
                ultrafastActive ? "default" : "ultrafast",
              );
              traits.changeSelect(speedSelect, String(update.value));
            }}
          />
        ) : null}
      </div>
    );
  }

  return null;
}

function UltracodeControl(props: { traits: TraitsSelectionInput }) {
  const traits = useTraitsSelection(props.traits);
  const { ultracodeToggle } = splitSpeed(traits.selectDescriptors, traits.booleanDescriptors);
  if (props.traits.provider !== "claudeAgent" || traits.modelIsUnavailable || !ultracodeToggle) {
    return null;
  }
  const on = ultracodeToggle.currentValue === true;
  return (
    <div className="flex rounded-lg bg-input/40 p-0.5">
      <button
        type="button"
        aria-pressed={on}
        data-checked={on || undefined}
        className={FOOTER_SEGMENT}
        onClick={() => traits.changeBoolean(ultracodeToggle.id, !on)}
      >
        <WorkflowIcon aria-hidden="true" className="size-3" />
        {ENGLISH_MODE_LABELS.ultracode}
      </button>
    </div>
  );
}

/** Permissions change rarely, so the footer names the mode and nests the choice in a menu. */
function PermissionsMenu(props: {
  runtimeMode: RuntimeMode;
  options: ReadonlyArray<RuntimeModeOption>;
  onChange: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = props.options.find((option) => option.mode === props.runtimeMode);
  if (!current) return null;
  const CurrentIcon = current.icon;
  return (
    <Menu
      onOpenChangeComplete={(open) => {
        if (open) focusCheckedPermission(triggerRef.current);
      }}
    >
      <MenuTrigger
        render={
          <button
            ref={triggerRef}
            type="button"
            data-composer-permissions-trigger
            aria-label={gt("Permissions: {mode}", { mode: current.label })}
            className="ms-auto flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-muted-foreground text-xs outline-none hover:bg-foreground/[0.09] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/[0.09] data-popup-open:text-foreground"
          />
        }
      >
        <CurrentIcon aria-hidden="true" className="size-3.5" />
        {current.label}
        <ChevronUpIcon aria-hidden="true" className="size-3" />
      </MenuTrigger>
      <MenuPopup side="top" align="end" {...composerFloatingLayerProps}>
        <ComposerPermissionsSection
          runtimeMode={props.runtimeMode}
          runtimeModeOptions={props.options}
          onRuntimeModeChange={props.onChange}
        />
      </MenuPopup>
    </Menu>
  );
}

/** The model picker's footer: speed stays one click away, permissions sit one menu deeper. */
export function ComposerPickerFooter(props: {
  traits: TraitsSelectionInput | null;
  runtimeMode: RuntimeMode;
  runtimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/70 bg-muted/40 px-3 py-2">
      {props.traits ? <SpeedControl traits={props.traits} /> : null}
      {props.traits ? <UltracodeControl traits={props.traits} /> : null}
      <PermissionsMenu
        runtimeMode={props.runtimeMode}
        options={props.runtimeModeOptions}
        onChange={props.onRuntimeModeChange}
      />
    </div>
  );
}

export function formatChoiceForSlider(choice: {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
}): ReasoningEffortOption {
  const { tickLabel, fullLabel } = formatEffortTickLabel(choice.id, choice.label);
  const semantic = resolveEffortSemanticColors(choice.id);
  const tooltipDescription = choice.description?.trim()
    ? `${fullLabel}: ${choice.description.trim()}`
    : fullLabel;
  return {
    value: choice.id,
    label: tickLabel,
    shortLabel: tickLabel,
    description: tooltipDescription,
    accentColorDark: semantic.dark,
    accentColorLight: semantic.light,
  };
}

const SPEED_PILL_BASE =
  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const SPEED_PILL_INACTIVE =
  "border-border/75 bg-background/60 text-muted-foreground hover:border-border hover:bg-accent/70 hover:text-foreground";
const SPEED_PILL_FAST_ACTIVE =
  "border-warning/55 bg-warning/15 text-warning-foreground hover:bg-warning/20";
const SPEED_PILL_ULTRA_ACTIVE = "border-primary/55 bg-primary/15 text-primary hover:bg-primary/20";
const SPEED_PILL_MODE_ACTIVE =
  "border-primary/50 bg-primary/14 text-foreground hover:bg-primary/18";

function UnifiedSpeedRow(props: { traitsInput: TraitsSelectionInput; traits: TraitsSelection }) {
  const gt = useGT();
  const { traitsInput, traits } = props;
  const { speedSelect, fastToggle, ultracodeToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  if (traits.modelIsUnavailable) return null;

  // Claude: ONLY 2 independent English Title-Case toggles when supported (`Fast Mode` + `Ultracode`).
  if (traitsInput.provider === "claudeAgent") {
    if (!fastToggle && !ultracodeToggle) return null;
    const fastActive = fastToggle?.currentValue === true;
    const ultracodeActive = ultracodeToggle?.currentValue === true;
    return (
      <div
        data-composer-speed-row="true"
        data-composer-speed-provider="claudeAgent"
        className="flex min-h-7 flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/55"
      >
        <span className="font-medium text-muted-foreground text-xs">
          {gt("Speed", { $context: "model speed setting" })}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {fastToggle ? (
            <button
              type="button"
              aria-pressed={fastActive}
              data-composer-fast-mode-toggle="true"
              data-checked={fastActive || undefined}
              onClick={() => traits.changeBoolean(fastToggle.id, !fastActive)}
              className={cn(
                SPEED_PILL_BASE,
                fastActive ? SPEED_PILL_FAST_ACTIVE : SPEED_PILL_INACTIVE,
              )}
            >
              <ZapIcon
                aria-hidden="true"
                className={cn("size-3.5 shrink-0", fastActive && "fill-current")}
              />
              <span>{ENGLISH_MODE_LABELS.fastMode}</span>
            </button>
          ) : null}
          {ultracodeToggle ? (
            <button
              type="button"
              aria-pressed={ultracodeActive}
              data-composer-ultracode-toggle="true"
              data-checked={ultracodeActive || undefined}
              onClick={() => traits.changeBoolean(ultracodeToggle.id, !ultracodeActive)}
              className={cn(
                SPEED_PILL_BASE,
                ultracodeActive ? SPEED_PILL_MODE_ACTIVE : SPEED_PILL_INACTIVE,
              )}
            >
              <WorkflowIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span>{ENGLISH_MODE_LABELS.ultracode}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  // GPT / Codex: ONLY 2 mutually exclusive English Title-Case toggles when supported (`Fast` + `Ultra Fast`).
  // Resets to `serviceTier = "default"` when toggled off; hides `Flex` / `Priority`.
  if (traitsInput.provider === "codex") {
    const fastModeControl = getFastModeDescriptor(traits.caps, traitsInput.modelOptions);
    if (!speedSelect || !fastModeControl || fastModeControl.kind !== "serviceTier") {
      return null;
    }
    const { fastChoice, ultrafastChoice } = fastModeControl;
    if (!fastChoice && !ultrafastChoice) return null;
    const currentValue = traits.selectValue(speedSelect);
    const fastActive =
      fastChoice !== null &&
      (currentValue === fastChoice.id || isFastServiceTierChoice({ id: currentValue, label: "" }));
    const ultrafastActive =
      ultrafastChoice !== null &&
      (currentValue === ultrafastChoice.id ||
        isUltrafastServiceTierChoice({ id: currentValue, label: "" }));

    return (
      <div
        data-composer-speed-row="true"
        data-composer-speed-provider="codex"
        className="flex min-h-7 flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/55"
      >
        <span className="font-medium text-muted-foreground text-xs">
          {gt("Speed", { $context: "model speed setting" })}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {fastChoice ? (
            <button
              type="button"
              aria-pressed={fastActive}
              data-composer-fast-mode-toggle="true"
              data-codex-speed-tier="fast"
              data-checked={fastActive || undefined}
              onClick={() => {
                const update = buildCodexSpeedTierSelectionUpdate(
                  traits.caps,
                  fastActive ? "default" : "fast",
                );
                traits.changeSelect(speedSelect, String(update.value));
              }}
              className={cn(
                SPEED_PILL_BASE,
                fastActive ? SPEED_PILL_FAST_ACTIVE : SPEED_PILL_INACTIVE,
              )}
            >
              <ZapIcon
                aria-hidden="true"
                className={cn("size-3.5 shrink-0", fastActive && "fill-current")}
              />
              <span>{ENGLISH_MODE_LABELS.fast}</span>
            </button>
          ) : null}
          {ultrafastChoice ? (
            <button
              type="button"
              aria-pressed={ultrafastActive}
              data-composer-ultrafast-mode-toggle="true"
              data-codex-speed-tier="ultrafast"
              data-checked={ultrafastActive || undefined}
              onClick={() => {
                const update = buildCodexSpeedTierSelectionUpdate(
                  traits.caps,
                  ultrafastActive ? "default" : "ultrafast",
                );
                traits.changeSelect(speedSelect, String(update.value));
              }}
              className={cn(
                SPEED_PILL_BASE,
                ultrafastActive ? SPEED_PILL_ULTRA_ACTIVE : SPEED_PILL_INACTIVE,
              )}
            >
              <FastBolt ultra />
              <span>{ENGLISH_MODE_LABELS.ultraFast}</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  // Other agents: render ZERO extra speed/mode toggles.
  return null;
}

/** Orca-aligned bottom footer: model-aware effort slider and provider-curated speed/mode toggles. */
export function ComposerUnifiedOptionsFooter(props: { traits: TraitsSelectionInput | null }) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const picker = use(DockedPickerContext);
  if (!props.traits) return null;
  return (
    <ComposerUnifiedOptionsFooterBody
      traitsInput={props.traits}
      picker={picker}
      locale={locale}
      gt={gt}
      messages={messages}
    />
  );
}

const PRESET_SLIDER_OPTIONS: ReadonlyArray<ReasoningEffortOption> = CUSTOM_EFFORT_TIERS.map(
  (tierId) => {
    const semantic = resolveEffortSemanticColors(tierId);
    return {
      value: tierId,
      label: CUSTOM_EFFORT_TIER_META[tierId].label,
      shortLabel: CUSTOM_EFFORT_TIER_META[tierId].label,
      description: CUSTOM_EFFORT_TIER_META[tierId].label,
      accentColorDark: semantic.dark,
      accentColorLight: semantic.light,
    };
  },
);

const LAST_RUNNER_PREFERENCE_SESSION_KEY = "prismux.reasoningSlider.lastRunnerPref.v1";

function readRememberedRunnerPreference(): Exclude<ReasoningRunnerPreference, "off"> {
  if (typeof window === "undefined") return "auto";
  try {
    const raw = window.sessionStorage.getItem(LAST_RUNNER_PREFERENCE_SESSION_KEY);
    if (!raw || raw === "off") return "auto";
    return raw as Exclude<ReasoningRunnerPreference, "off">;
  } catch {
    return "auto";
  }
}

function writeRememberedRunnerPreference(pref: Exclude<ReasoningRunnerPreference, "off">): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(LAST_RUNNER_PREFERENCE_SESSION_KEY, pref);
  } catch {
    // Ignore storage quota or private browsing restrictions.
  }
}

/** Computes the next reasoning slider preference when toggling between runner & minimal orb styles. */
export function resolveToggledReasoningSliderPreference(
  current: ReasoningRunnerPreference | undefined,
  rememberedRunner: Exclude<ReasoningRunnerPreference, "off"> = "auto",
): ReasoningRunnerPreference {
  if (current === "off") {
    return rememberedRunner;
  }
  return "off";
}

function ComposerUnifiedOptionsFooterBody(props: {
  traitsInput: TraitsSelectionInput;
  picker: DockedPickerContextValue;
  locale: string;
  gt: ReturnType<typeof useGT>;
  messages: ReturnType<typeof useMessages>;
}) {
  const { traitsInput, picker, locale, gt, messages } = props;
  const modelLabel = picker.modelLabel;
  const isZh = (locale ?? "zh").toLowerCase().startsWith("zh");
  const prismuxActions = useOptionalPrismuxActions();
  const reasoningSliderConfig = useOptionalPrismuxReasoningSlider();
  const [fallbackMinimalSlider, setFallbackMinimalSlider] = useState(false);
  const customEffortConfig = useCustomEffortGroupConfig();
  const hasConfiguredCustomTiers = countConfiguredCustomEffortTiers(customEffortConfig) > 0;
  const isPresetMode = picker.sliderMode === "preset" && hasConfiguredCustomTiers;
  const [livePreviewValue, setLivePreviewValue] = useState<string | null>(null);
  const traits = useTraitsSelection(traitsInput);
  const sliderLocale: ReasoningEffortLocale = isZh ? "zh" : "en";
  const persistedPreference = reasoningSliderConfig?.preference;
  const effectiveRunnerPreference: ReasoningRunnerPreference | undefined = prismuxActions
    ? persistedPreference
    : fallbackMinimalSlider
      ? "off"
      : persistedPreference;
  const isMinimalSlider = effectiveRunnerPreference === "off";
  const { effort } = columnControls(traits.selectDescriptors, traits.booleanDescriptors);
  const { speedSelect, fastToggle, ultracodeToggle } = splitSpeed(
    traits.selectDescriptors,
    traits.booleanDescriptors,
  );
  const fastModeControl = getFastModeDescriptor(traits.caps, traitsInput.modelOptions);

  // Preload runner sprites for all 5 configured preset tiers so cross-role slider drags never flash.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- prewarms lazy WebP runner sprite cache for configured 5-tier presets
  useEffect(() => {
    if (!hasConfiguredCustomTiers) return;
    const targets = CUSTOM_EFFORT_TIERS.flatMap((tierId) => {
      const slot = customEffortConfig.tiers[tierId];
      if (!slot) return [];
      const entry = picker.instanceEntries?.find((item) => item.instanceId === slot.instanceId);
      return [
        {
          modelId: slot.model,
          provider: entry?.driverKind ?? null,
        },
      ];
    });
    if (targets.length > 0) {
      void preloadReasoningRunnerSprites(targets, reasoningSliderConfig?.deepseekDefaultRunner);
    }
  }, [
    customEffortConfig.tiers,
    hasConfiguredCustomTiers,
    picker.instanceEntries,
    reasoningSliderConfig?.deepseekDefaultRunner,
  ]);

  if (traits.modelIsUnavailable && !isPresetMode) {
    const readOnlyRows = traits.descriptors
      .map((descriptor) => ({ descriptor, value: traits.currentLabel(descriptor) }))
      .filter((entry): entry is { descriptor: ProviderOptionDescriptor; value: string } =>
        Boolean(entry.value),
      );
    if (readOnlyRows.length === 0) return null;
    return (
      <div className="flex flex-col gap-1.5 px-3 py-2.5">
        {readOnlyRows.map(({ descriptor, value }) => (
          <div key={descriptor.id} className="flex items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground">{descriptor.label}</span>
            <span className="truncate font-medium text-foreground">{value}</span>
          </div>
        ))}
      </div>
    );
  }

  const hasEffort = effort !== null;
  const hasCuratedSpeedRow =
    (traitsInput.provider === "claudeAgent" && (fastToggle !== null || ultracodeToggle !== null)) ||
    (traitsInput.provider === "codex" &&
      speedSelect !== null &&
      fastModeControl?.kind === "serviceTier" &&
      (fastModeControl.fastChoice !== null || fastModeControl.ultrafastChoice !== null));
  if (!isPresetMode && !hasEffort && !hasCuratedSpeedRow) {
    return null;
  }

  const locked =
    !isPresetMode &&
    effort?.descriptor.id === traits.primarySelectDescriptor?.id &&
    traits.ultrathinkInBodyText;

  let sliderOptions: ReadonlyArray<ReasoningEffortOption> | null = null;
  let sliderValue: string | null = null;
  let handleSliderChange: ((nextValue: string) => void) | undefined;
  let sliderModelId: string | null | undefined = traitsInput.model;
  let sliderModelName: string | null | undefined = modelLabel;
  let sliderProvider: string | null | undefined = traitsInput.provider;

  if (isPresetMode) {
    sliderOptions = PRESET_SLIDER_OPTIONS;
    sliderValue = customEffortConfig.activeTier;
    const previewTier: CustomEffortTierId =
      livePreviewValue &&
      (livePreviewValue === "low" ||
        livePreviewValue === "med" ||
        livePreviewValue === "high" ||
        livePreviewValue === "max" ||
        livePreviewValue === "ultra")
        ? livePreviewValue
        : customEffortConfig.activeTier;
    const visualSlot = customEffortConfig.tiers[previewTier];
    if (visualSlot) {
      const slotEntry = picker.instanceEntries?.find(
        (item) => item.instanceId === visualSlot.instanceId,
      );
      const slotModelMeta = picker.modelOptionsByInstance
        ?.get(visualSlot.instanceId)
        ?.find((item) => item.slug === visualSlot.model);
      sliderModelId = visualSlot.model;
      sliderModelName = slotModelMeta?.name ?? visualSlot.model;
      sliderProvider = slotEntry?.driverKind ?? traitsInput.provider;
    }
    handleSliderChange = (nextValue: string) => {
      if (
        nextValue === "low" ||
        nextValue === "med" ||
        nextValue === "high" ||
        nextValue === "max" ||
        nextValue === "ultra"
      ) {
        picker.onActivateCustomTier?.(nextValue);
      }
    };
  } else if (effort?.kind === "select") {
    const rawChoices = selectableProviderOptionChoices(effort.descriptor);
    const choices = filterConcreteReasoningChoices(rawChoices);
    if (choices.length > 0) {
      sliderOptions = choices.map((choice) => formatChoiceForSlider(choice));
      sliderValue = resolveConcreteReasoningValue(
        choices,
        traits.selectValue(effort.descriptor),
        choices.length !== rawChoices.length,
      );
      handleSliderChange = (nextValue: string) => traits.changeSelect(effort.descriptor, nextValue);
    }
  } else if (effort?.kind === "boolean") {
    const on = effort.descriptor.currentValue === true;
    const offColors = resolveEffortSemanticColors("off");
    const onColors = resolveEffortSemanticColors("on");
    sliderOptions = [
      {
        value: "off",
        label: ENGLISH_MODE_LABELS.off,
        shortLabel: ENGLISH_MODE_LABELS.off,
        accentColorDark: offColors.dark,
        accentColorLight: offColors.light,
      },
      {
        value: "on",
        label: ENGLISH_MODE_LABELS.on,
        shortLabel: ENGLISH_MODE_LABELS.on,
        accentColorDark: onColors.dark,
        accentColorLight: onColors.light,
      },
    ];
    sliderValue = on ? "on" : "off";
    handleSliderChange = (nextValue: string) =>
      traits.changeBoolean(effort.descriptor.id, nextValue === "on");
  }

  const displayedEffortValue = livePreviewValue ?? sliderValue;
  const brainEffortLabel = (() => {
    if (!displayedEffortValue) return "-";
    if (isPresetMode) {
      const meta =
        CUSTOM_EFFORT_TIER_META[displayedEffortValue as CustomEffortTierId] ??
        CUSTOM_EFFORT_TIER_META[customEffortConfig.activeTier];
      return meta.label;
    }
    const matchedOption = sliderOptions?.find((opt) => opt.value === displayedEffortValue);
    if (matchedOption?.shortLabel) return matchedOption.shortLabel;
    return formatEffortTickLabel(displayedEffortValue).tickLabel;
  })();

  const badgeBrandId = resolveModelRowBrandId({
    slug: sliderModelId ?? "",
    name: sliderModelName,
  });
  const badgeModelCodeName = formatPickerBadgeModelCodeName(sliderModelName, sliderModelId);
  const badgeEffortSemantic = resolveEffortSemanticColors(displayedEffortValue ?? brainEffortLabel);
  const badgeTelemetryStyle = {
    "--pmx-effort-color-dark": badgeEffortSemantic.dark,
    "--pmx-effort-color-light": badgeEffortSemantic.light,
    "--pmx-effort-glow-dark": badgeEffortSemantic.glowDark,
    "--pmx-effort-glow-light": badgeEffortSemantic.glowLight,
  } as CSSProperties;

  const handleBrainClick = () => {
    if (prismuxActions) {
      prismuxActions.setAppearance((prev) => {
        const current = normalizeReasoningSliderConfig(
          prev.reasoningSlider,
          DEFAULT_REASONING_SLIDER_CONFIG,
        );
        if (current.preference !== "off") {
          writeRememberedRunnerPreference(current.preference);
        }
        const remembered = readRememberedRunnerPreference();
        return {
          ...prev,
          reasoningSlider: normalizeReasoningSliderConfig({
            ...current,
            preference: resolveToggledReasoningSliderPreference(current.preference, remembered),
          }),
        };
      });
      return;
    }
    const nextPreference = resolveToggledReasoningSliderPreference(
      effectiveRunnerPreference,
      readRememberedRunnerPreference(),
    );
    setFallbackMinimalSlider(nextPreference === "off");
  };

  const brainTooltip = isMinimalSlider
    ? isZh
      ? `${badgeModelCodeName} · ${brainEffortLabel} · 极简滑块（点击切回奔跑小人滑块）`
      : `${badgeModelCodeName} · ${brainEffortLabel} · Minimal slider (click for animated runner)`
    : isZh
      ? `${badgeModelCodeName} · ${brainEffortLabel}（点击切换极简滑块）`
      : `${badgeModelCodeName} · ${brainEffortLabel} (click to switch to minimal slider)`;

  const badgeModelSizeClass = resolveTelemetryLabelSizeClass(badgeModelCodeName);
  const badgeEffortSizeClass = resolveTelemetryLabelSizeClass(brainEffortLabel);
  const isUnifiedTelemetryTile = Boolean(picker.isUnifiedLayout);

  const telemetryBadgeButton = (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            data-model-picker-brain-badge="true"
            data-model-picker-brain-effort={brainEffortLabel}
            data-model-picker-badge-model-code={badgeModelCodeName}
            data-model-picker-slider-style={isMinimalSlider ? "minimal" : "runner"}
            data-pmx-effort-badge-tile="true"
            aria-pressed={isMinimalSlider}
            onClick={handleBrainClick}
            aria-label={brainTooltip}
            style={badgeTelemetryStyle}
            className={cn(
              "relative flex cursor-pointer flex-col items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isUnifiedTelemetryTile
                ? cn(
                    "w-15 shrink-0 self-stretch gap-0 border-r border-border bg-[var(--pmx-picker-rail-surface)] px-1 py-1",
                    isMinimalSlider
                      ? "min-h-[46px] bg-foreground/[0.055] hover:bg-foreground/[0.09]"
                      : "min-h-[52px] hover:bg-foreground/[0.045]",
                  )
                : cn(
                    "w-15 shrink-0 min-h-[48px] gap-0 rounded-lg border px-1 py-1",
                    isMinimalSlider
                      ? "border-foreground/[0.18] bg-foreground/[0.06] hover:bg-foreground/[0.1]"
                      : "border-transparent hover:border-foreground/[0.1] hover:bg-foreground/[0.05]",
                  ),
            )}
          >
            {isMinimalSlider ? (
              <span
                aria-hidden="true"
                data-model-picker-minimal-indicator="true"
                className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-foreground/55"
              />
            ) : null}
            <AgentBrandLogo
              provider={badgeBrandId ?? sliderProvider ?? "custom"}
              size={isMinimalSlider ? 14 : 15}
              className="mb-0.5 shrink-0"
              iconClassName="text-foreground"
            />
            <span
              data-model-picker-badge-model="true"
              className={cn(
                "max-w-full truncate font-semibold leading-tight tracking-tight text-foreground/92",
                badgeModelSizeClass,
              )}
            >
              {badgeModelCodeName}
            </span>
            <span
              data-model-picker-brain-label="true"
              data-pmx-effort-badge-color="true"
              className={cn(
                "max-w-full truncate pb-px font-bold leading-snug tracking-tight tabular-nums",
                badgeEffortSizeClass,
              )}
            >
              {brainEffortLabel}
            </span>
          </button>
        }
      />
      <TooltipPopup side="left" sideOffset={8} align="center">
        {brainTooltip}
      </TooltipPopup>
    </Tooltip>
  );

  const sliderNode =
    sliderOptions && sliderOptions.length > 0 ? (
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <PrismuxReasoningEffortSlider
          modelId={sliderModelId}
          modelName={sliderModelName}
          provider={sliderProvider}
          options={sliderOptions}
          value={sliderValue}
          disabled={locked}
          locale={sliderLocale}
          label={null}
          showStops={false}
          showScaleTicks
          showRunner
          runnerPreference={effectiveRunnerPreference}
          runnerSizePercent={reasoningSliderConfig?.runnerSizePercent}
          deepseekDefaultRunner={reasoningSliderConfig?.deepseekDefaultRunner}
          compact
          ariaLabel={gt("Reasoning effort")}
          onPreviewChange={(previewVal) => {
            setLivePreviewValue(previewVal);
            if (
              isPresetMode &&
              (previewVal === null ||
                previewVal === "low" ||
                previewVal === "med" ||
                previewVal === "high" ||
                previewVal === "max" ||
                previewVal === "ultra")
            ) {
              picker.setPreviewTierId?.(previewVal);
            }
          }}
          onChange={handleSliderChange}
        />
        {locked ? (
          <div className="text-xs text-muted-foreground/85">
            {messages(ULTRATHINK_IN_BODY_NOTE)}
          </div>
        ) : null}
      </div>
    ) : null;

  if (picker.isUnifiedLayout) {
    return (
      <div
        data-composer-unified-options="true"
        data-composer-effort-mode={isPresetMode ? "preset" : "model"}
        data-composer-slider-style={isMinimalSlider ? "minimal" : "runner"}
        className="flex flex-col"
      >
        {sliderNode ? (
          <div className="flex items-stretch">
            {/* Full-bleed bottom-left live telemetry tile (brand logo + model codename + semantic effort) aligned flush under w-15 rail */}
            {telemetryBadgeButton}

            {/* Bottom-right compact animated reasoning slider with equidistant non-interactive scale labels */}
            <div className="flex min-w-0 flex-1 items-center px-3.5 py-1">{sliderNode}</div>
          </div>
        ) : null}

        {hasCuratedSpeedRow ? (
          <div className={cn("px-3 pb-2", sliderNode && "border-t border-border pt-1.5")}>
            <UnifiedSpeedRow traitsInput={traitsInput} traits={traits} />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-composer-unified-options="true"
      data-composer-slider-style={isMinimalSlider ? "minimal" : "runner"}
      className="flex flex-col gap-2 px-3 py-2.5"
    >
      {sliderNode ? (
        <div className="flex items-center gap-2.5">
          {telemetryBadgeButton}
          {sliderNode}
        </div>
      ) : null}

      <UnifiedSpeedRow traitsInput={traitsInput} traits={traits} />
    </div>
  );
}
