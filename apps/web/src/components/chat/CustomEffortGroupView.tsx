import type { ProviderDriverKind, ProviderInstanceId } from "@prismux/core-contracts";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { type CSSProperties, memo, useState } from "react";
import { cn } from "~/lib/utils";
import { AgentBrandLogo, resolveProviderEntryDisplayName } from "../../prismux/agentBrand";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  buildSmartDefaultCustomEffortTiers,
  clearCustomEffortGroupTiers,
  CUSTOM_EFFORT_TIER_META,
  CUSTOM_EFFORT_TIERS,
  pickEffortIdForTierRank,
  replaceCustomEffortGroupTiers,
  resolveModelReasoningChoicesForPicker,
  setCustomEffortGroupPersistentEnabled,
  setCustomEffortTierMapping,
  useCustomEffortGroupConfig,
  type CustomEffortTierId,
} from "./customEffortGroupStore";
import {
  formatEffortTickLabel,
  resolveEffortSemanticColors,
  resolveModelRowBrandId,
} from "./ProviderModelPicker.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { getDisplayModelName, type ModelEsque } from "./providerIconUtils";

const FIXED_UPWARD_COLLISION_AVOIDANCE = { side: "none", align: "shift" } as const;

const TIER_PILLAR_HEIGHT_CLASS: Readonly<Record<CustomEffortTierId, string>> = {
  low: "h-2.5",
  med: "h-3.5",
  high: "h-4.5",
  max: "h-5.5",
  ultra: "h-6.5",
};

interface SelectableModelRecord {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly providerName: string;
  readonly slug: string;
  readonly displayName: string;
  readonly entry: ProviderInstanceEntry;
}

interface GroupedModelSection {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  readonly items: ReadonlyArray<SelectableModelRecord>;
}

const TIER_RANK_BY_ID: Readonly<Record<CustomEffortTierId, number>> = {
  low: 0,
  med: 0.35,
  high: 0.65,
  max: 0.85,
  ultra: 1,
};

function encodeModelValue(instanceId: ProviderInstanceId, slug: string): string {
  return `${instanceId}\u0000${slug}`;
}

function decodeModelValue(
  raw: string,
): { readonly instanceId: ProviderInstanceId; readonly slug: string } | null {
  if (!raw) return null;
  const sep = raw.indexOf("\u0000");
  if (sep <= 0) return null;
  const instanceId = raw.slice(0, sep) as ProviderInstanceId;
  const slug = raw.slice(sep + 1);
  if (!slug) return null;
  return { instanceId, slug };
}

function SelectDirectionChevron(props: { readonly open: boolean }) {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      data-custom-effort-select-chevron="true"
      data-chevron-direction={props.open ? "up" : "right"}
      className={cn(
        "-me-0.5 size-3 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
        props.open ? "-rotate-90 text-foreground" : "rotate-0 text-muted-foreground/70",
      )}
    />
  );
}

function TierModelSelect(props: {
  readonly tierId: CustomEffortTierId;
  readonly tierLabel: string;
  readonly selectedValue: string;
  readonly selectedLabel: string;
  readonly selectedBrandId: ReturnType<typeof resolveModelRowBrandId> | null;
  readonly selectedEntry: ProviderInstanceEntry | null;
  readonly modelMissingInCatalog: boolean;
  readonly missingModelSlug: string | null;
  readonly groupedByInstance: ReadonlyArray<GroupedModelSection>;
  readonly onSelectValue: (nextRaw: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const hasSelection = props.selectedValue.length > 0;

  return (
    <Select
      modal={false}
      open={open}
      onOpenChange={setOpen}
      value={hasSelection ? props.selectedValue : null}
      onValueChange={(nextValue) => {
        if (typeof nextValue !== "string" || !nextValue) return;
        props.onSelectValue(nextValue);
      }}
    >
      <SelectTrigger
        variant="soft"
        size="xs"
        data-custom-effort-tier-model={props.tierId}
        data-open={open ? "true" : "false"}
        aria-label={gt("{tier} tier model", { tier: props.tierLabel })}
        icon={<SelectDirectionChevron open={open} />}
        className={cn(
          "h-7 min-w-0 flex-1 rounded-lg border px-2 transition-colors",
          open
            ? "border-[var(--pmx-picker-cap-active-border)] bg-[var(--pmx-picker-cap-active-bg)]"
            : "border-[var(--pmx-picker-slot-border)] bg-[var(--pmx-picker-slot-bg)] hover:border-[var(--pmx-picker-slot-hover-border)] hover:bg-[var(--pmx-picker-slot-hover-bg)]",
        )}
      >
        <span
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 text-2xs font-medium",
            hasSelection ? "text-foreground" : "text-muted-foreground/80",
          )}
        >
          {props.selectedBrandId ? (
            <AgentBrandLogo
              provider={props.selectedBrandId}
              size={14}
              className="shrink-0"
              iconClassName="text-foreground"
            />
          ) : props.selectedEntry ? (
            <ProviderInstanceIcon
              driverKind={props.selectedEntry.driverKind}
              displayName={props.selectedEntry.displayName}
              instanceId={props.selectedEntry.instanceId}
              accentColor={props.selectedEntry.accentColor}
              acpRegistryAgentId={props.selectedEntry.acpRegistryAgentId}
              acpRegistryIconUrl={props.selectedEntry.acpRegistryIconUrl}
              showBadge={false}
              className="size-3.5 shrink-0"
              iconClassName="size-3.5"
            />
          ) : null}
          <span className="min-w-0 flex-1 truncate text-left">{props.selectedLabel}</span>
        </span>
      </SelectTrigger>

      <SelectPopup
        side="top"
        align="start"
        sideOffset={6}
        alignItemWithTrigger={false}
        collisionAvoidance={FIXED_UPWARD_COLLISION_AVOIDANCE}
        matchTriggerWidth={false}
        data-model-picker-neutral="true"
        data-model-picker-option-menu=""
        data-custom-effort-tier-model-popup={props.tierId}
        {...composerFloatingLayerProps}
        className="max-h-60 min-w-56 max-w-72"
      >
        {props.modelMissingInCatalog && props.missingModelSlug ? (
          <SelectItem
            value={props.selectedValue}
            className="bg-foreground/[0.08] font-semibold text-foreground"
          >
            <span className="flex min-w-0 items-center justify-between gap-2 text-2xs">
              <span className="truncate font-semibold">
                {gt("{model} (Unavailable)", { model: props.missingModelSlug })}
              </span>
              <CheckIcon
                aria-hidden="true"
                className="size-3 shrink-0 text-foreground"
                strokeWidth={2.5}
              />
            </span>
          </SelectItem>
        ) : null}

        {props.groupedByInstance.map((group) => (
          <SelectGroup key={group.instanceId}>
            <SelectGroupLabel>{group.label}</SelectGroupLabel>
            {group.items.map((item) => {
              const isCurrent = item.key === props.selectedValue;
              const brandId = resolveModelRowBrandId({
                slug: item.slug,
                name: item.displayName,
              });
              return (
                <SelectItem
                  key={item.key}
                  value={item.key}
                  data-custom-effort-model-option={item.slug}
                  className={cn(isCurrent && "bg-foreground/[0.09] text-foreground")}
                >
                  <span className="flex min-w-0 items-center justify-between gap-2 text-2xs">
                    <span className="flex min-w-0 items-center gap-2">
                      {brandId !== null ? (
                        <AgentBrandLogo
                          provider={brandId}
                          size={14}
                          className="shrink-0"
                          iconClassName="text-foreground"
                        />
                      ) : (
                        <ProviderInstanceIcon
                          driverKind={item.entry.driverKind}
                          displayName={item.entry.displayName}
                          instanceId={item.entry.instanceId}
                          accentColor={item.entry.accentColor}
                          acpRegistryAgentId={item.entry.acpRegistryAgentId}
                          acpRegistryIconUrl={item.entry.acpRegistryIconUrl}
                          showBadge={false}
                          className="size-3.5 shrink-0"
                          iconClassName="size-3.5"
                        />
                      )}
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          isCurrent ? "font-semibold" : "font-medium",
                        )}
                      >
                        {item.displayName}
                      </span>
                    </span>
                    <CheckIcon
                      aria-hidden="true"
                      className={cn(
                        "size-3 shrink-0 text-foreground transition-opacity",
                        isCurrent ? "opacity-100" : "opacity-0",
                      )}
                      strokeWidth={2.5}
                    />
                  </span>
                </SelectItem>
              );
            })}
          </SelectGroup>
        ))}
      </SelectPopup>
    </Select>
  );
}

function TierEffortSelect(props: {
  readonly tierId: CustomEffortTierId;
  readonly tierLabel: string;
  readonly value: string;
  readonly choices: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly onSelectEffort: (nextEffort: string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const currentChoice = props.choices.find((choice) => choice.id === props.value);
  const currentLabel = currentChoice
    ? formatEffortTickLabel(currentChoice.id, currentChoice.label).tickLabel
    : props.value
      ? formatEffortTickLabel(props.value).tickLabel
      : "-";
  const valueSemantic = resolveEffortSemanticColors(props.value || currentLabel);
  const valueSemanticStyle = {
    "--pmx-effort-color-dark": valueSemantic.dark,
    "--pmx-effort-color-light": valueSemantic.light,
  } as CSSProperties;

  return (
    <Select
      modal={false}
      open={open}
      onOpenChange={setOpen}
      value={props.value}
      onValueChange={(nextValue) => {
        if (typeof nextValue !== "string") return;
        props.onSelectEffort(nextValue);
      }}
    >
      <SelectTrigger
        variant="soft"
        size="xs"
        data-custom-effort-tier-effort={props.tierId}
        data-open={open ? "true" : "false"}
        aria-label={gt("{tier} target effort", { tier: props.tierLabel })}
        icon={<SelectDirectionChevron open={open} />}
        className={cn(
          "h-7 w-[4.5rem] shrink-0 rounded-lg border px-2 transition-colors",
          open
            ? "border-[var(--pmx-picker-cap-active-border)] bg-[var(--pmx-picker-cap-active-bg)]"
            : "border-[var(--pmx-picker-slot-border)] bg-[var(--pmx-picker-slot-bg)] hover:border-[var(--pmx-picker-slot-hover-border)] hover:bg-[var(--pmx-picker-slot-hover-bg)]",
        )}
      >
        <span
          data-pmx-effort-badge-color={props.value ? "true" : undefined}
          style={props.value ? valueSemanticStyle : undefined}
          className="min-w-0 flex-1 truncate text-left text-2xs font-semibold tabular-nums"
        >
          {currentLabel}
        </span>
      </SelectTrigger>

      <SelectPopup
        side="top"
        align="end"
        sideOffset={6}
        alignItemWithTrigger={false}
        collisionAvoidance={FIXED_UPWARD_COLLISION_AVOIDANCE}
        matchTriggerWidth={false}
        data-model-picker-neutral="true"
        data-model-picker-option-menu=""
        data-custom-effort-tier-effort-popup={props.tierId}
        {...composerFloatingLayerProps}
        className="max-h-52 min-w-28"
      >
        {props.choices.map((choice) => {
          const { tickLabel } = formatEffortTickLabel(choice.id, choice.label);
          const isCurrent = choice.id === props.value;
          return (
            <SelectItem
              key={choice.id}
              value={choice.id}
              className={cn(isCurrent && "bg-foreground/[0.09] text-foreground")}
            >
              <span className="flex min-w-0 items-center justify-between gap-2 text-2xs">
                <span className={cn("truncate", isCurrent ? "font-semibold" : "font-medium")}>
                  {tickLabel}
                </span>
                <CheckIcon
                  aria-hidden="true"
                  className={cn(
                    "size-3 shrink-0 text-foreground transition-opacity",
                    isCurrent ? "opacity-100" : "opacity-0",
                  )}
                  strokeWidth={2.5}
                />
              </span>
            </SelectItem>
          );
        })}
      </SelectPopup>
    </Select>
  );
}

export const CustomEffortGroupView = memo(function CustomEffortGroupView(props: {
  readonly instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
  readonly lockedProvider: ProviderDriverKind | null;
  readonly lockedContinuationGroupKey?: string | null | undefined;
  readonly onBack: () => void;
  readonly onActivateTier?: ((tier: CustomEffortTierId) => void) | undefined;
}) {
  const gt = useGT();
  const config = useCustomEffortGroupConfig();

  const selectableModels: SelectableModelRecord[] = [];
  for (const entry of props.instanceEntries) {
    if (!isProviderInstancePickerReady(entry)) continue;
    if (props.lockedProvider !== null) {
      if (entry.driverKind !== props.lockedProvider) continue;
      if (
        props.lockedContinuationGroupKey &&
        entry.continuationGroupKey !== props.lockedContinuationGroupKey
      ) {
        continue;
      }
    }
    const options = props.modelOptionsByInstance.get(entry.instanceId) ?? [];
    const providerName = resolveProviderEntryDisplayName(entry);
    for (const option of options) {
      if (option.isUnavailable) continue;
      selectableModels.push({
        key: encodeModelValue(entry.instanceId, option.slug),
        instanceId: entry.instanceId,
        driverKind: entry.driverKind,
        providerName,
        slug: option.slug,
        displayName: getDisplayModelName(option),
        entry,
      });
    }
  }

  const groupedMap = new Map<
    ProviderInstanceId,
    {
      readonly instanceId: ProviderInstanceId;
      readonly label: string;
      readonly items: SelectableModelRecord[];
    }
  >();
  for (const item of selectableModels) {
    const existing = groupedMap.get(item.instanceId);
    if (existing) {
      existing.items.push(item);
    } else {
      groupedMap.set(item.instanceId, {
        instanceId: item.instanceId,
        label: item.providerName,
        items: [item],
      });
    }
  }
  const groupedByInstance: ReadonlyArray<GroupedModelSection> = [...groupedMap.values()];
  const selectableByKey = new Map(selectableModels.map((item) => [item.key, item] as const));
  const entryByInstanceId = new Map(
    props.instanceEntries.map((entry) => [entry.instanceId, entry] as const),
  );

  const hasAnyMapping = CUSTOM_EFFORT_TIERS.some((tier) => config.tiers[tier] !== null);
  const isPresetActive = config.persistentEnabled && hasAnyMapping;

  return (
    <div
      data-custom-effort-group-view="true"
      data-custom-effort-console-state={isPresetActive ? "active" : "standby"}
      className="flex h-[calc(3.25rem+min(19.75rem,56vh))] min-h-0 flex-col overflow-hidden"
    >
      {/* Monolith Console Header (52px, flush with left rail 5-TIER Mode Cap) */}
      <div className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-border px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            data-custom-effort-group-back="true"
            onClick={props.onBack}
            className="inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
            aria-label={gt("Back to models")}
          >
            <ArrowLeftIcon className="size-3.5" aria-hidden="true" />
          </button>
          <span className="truncate text-xs font-semibold tracking-tight text-foreground">
            <T>Custom Effort Group</T>
          </span>
          <span
            data-custom-effort-status-badge={isPresetActive ? "active" : "standby"}
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold tracking-wide",
              isPresetActive
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300"
                : "border-foreground/[0.1] bg-foreground/[0.04] text-muted-foreground",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                isPresetActive ? "bg-emerald-500 dark:bg-emerald-400" : "bg-muted-foreground/45",
              )}
            />
            {isPresetActive
              ? gt("Active", { $context: "5-tier preset status" })
              : gt("Standby", { $context: "5-tier preset status" })}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-custom-effort-group-autofill="true"
                  onClick={() => {
                    const filled = buildSmartDefaultCustomEffortTiers({
                      instanceEntries: props.instanceEntries,
                      modelOptionsByInstance: props.modelOptionsByInstance,
                      activeInstanceId: props.activeInstanceId,
                      activeModel: props.activeModel,
                    });
                    replaceCustomEffortGroupTiers(filled);
                  }}
                  aria-label={gt("Auto-fill 5 tiers from active model")}
                  className="inline-flex size-6.5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                />
              }
            >
              <SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipPopup side="top">
              <T>Auto-fill 5 tiers from active model</T>
            </TooltipPopup>
          </Tooltip>

          {hasAnyMapping ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    data-custom-effort-group-clear="true"
                    onClick={() => clearCustomEffortGroupTiers()}
                    className="inline-flex size-6.5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/12 hover:text-destructive"
                    aria-label={gt("Clear all mappings")}
                  />
                }
              >
                <RotateCcwIcon className="size-3.5" aria-hidden="true" />
              </TooltipTrigger>
              <TooltipPopup side="top">
                <T>Clear all mappings</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}

          <span className="mx-0.5 h-3.5 w-px bg-border" aria-hidden="true" />

          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex items-center">
                  <Switch
                    size="sm"
                    checked={config.persistentEnabled}
                    data-custom-effort-group-persistent-toggle="true"
                    aria-label={gt("Default to 5-tier preset slider")}
                    onCheckedChange={(checked) => {
                      let tiersSnapshot = config.tiers;
                      if (checked && !hasAnyMapping) {
                        const filled = buildSmartDefaultCustomEffortTiers({
                          instanceEntries: props.instanceEntries,
                          modelOptionsByInstance: props.modelOptionsByInstance,
                          activeInstanceId: props.activeInstanceId,
                          activeModel: props.activeModel,
                        });
                        replaceCustomEffortGroupTiers(filled);
                        tiersSnapshot = filled;
                      }
                      setCustomEffortGroupPersistentEnabled(checked);
                      if (checked) {
                        const targetTier = tiersSnapshot[config.activeTier]
                          ? config.activeTier
                          : (CUSTOM_EFFORT_TIERS.find((tier) => tiersSnapshot[tier] !== null) ??
                            null);
                        if (targetTier) {
                          props.onActivateTier?.(targetTier);
                        }
                      }
                    }}
                  />
                </span>
              }
            />
            <TooltipPopup side="top">
              <T>When on, opening the picker directly uses your 5-tier preset slider</T>
            </TooltipPopup>
          </Tooltip>
        </div>
      </div>

      {/* Monolith Console 5-Tier Ladder (Progressive Vertical Pillars) */}
      <div
        className={cn(
          "flex min-h-0 flex-1 flex-col justify-between gap-1.5 overflow-y-auto px-2.5 py-2.5 transition-opacity duration-200",
          !isPresetActive && "opacity-70",
        )}
      >
        {CUSTOM_EFFORT_TIERS.map((tierId) => {
          const meta = CUSTOM_EFFORT_TIER_META[tierId];
          const semantic = resolveEffortSemanticColors(tierId);
          const mapping = config.tiers[tierId];
          const isActiveRow = isPresetActive && config.activeTier === tierId && mapping !== null;
          const mappedEntry = mapping ? entryByInstanceId.get(mapping.instanceId) : undefined;
          const reasoning =
            mapping && mappedEntry
              ? resolveModelReasoningChoicesForPicker({
                  driverKind: mappedEntry.driverKind,
                  modelSlug: mapping.model,
                  models: mappedEntry.models,
                })
              : null;
          const selectedModelVal = mapping
            ? encodeModelValue(mapping.instanceId, mapping.model)
            : "";
          const selectedRecord = selectedModelVal
            ? (selectableByKey.get(selectedModelVal) ?? null)
            : null;
          const modelBrandId = mapping
            ? resolveModelRowBrandId({
                slug: mapping.model,
                name: selectedRecord?.displayName,
              })
            : null;
          const modelMissingInCatalog = mapping !== null && selectedRecord === null;
          const selectedModelLabel = !mapping
            ? gt("Select model...")
            : selectedRecord
              ? selectedRecord.displayName
              : gt("{model} (Unavailable)", { model: mapping.model });

          const semanticStyle = {
            "--pmx-effort-color-dark": semantic.dark,
            "--pmx-effort-color-light": semantic.light,
          } as CSSProperties;

          return (
            <div
              key={tierId}
              data-custom-effort-tier-row={tierId}
              data-custom-effort-tier-active={isActiveRow ? "true" : undefined}
              style={semanticStyle}
              className={cn(
                "group/tier flex min-h-11 flex-1 items-center gap-2 rounded-xl border px-2.5 transition-colors",
                isActiveRow
                  ? "border-[var(--pmx-picker-row-active-border)] bg-[var(--pmx-picker-row-active-bg)]"
                  : "border-foreground/[0.055] bg-foreground/[0.02] hover:border-foreground/[0.1] hover:bg-foreground/[0.04]",
              )}
            >
              {/* Progressive vertical intensity pillar + clickable tier label */}
              <button
                type="button"
                disabled={!mapping || !config.persistentEnabled}
                onClick={() => {
                  if (mapping && config.persistentEnabled) {
                    props.onActivateTier?.(tierId);
                  }
                }}
                aria-label={
                  mapping
                    ? config.persistentEnabled
                      ? gt("Activate {tier} preset", { tier: meta.label })
                      : gt("Enable 5-tier preset switch to activate {tier}", { tier: meta.label })
                    : gt("Select a model first")
                }
                className={cn(
                  "flex w-13 shrink-0 items-center gap-2 py-1 text-left transition-opacity outline-none",
                  mapping && config.persistentEnabled
                    ? "cursor-pointer hover:opacity-95"
                    : "cursor-default",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "w-[3.5px] shrink-0 rounded-full transition-all",
                    TIER_PILLAR_HEIGHT_CLASS[tierId],
                    !mapping && "opacity-35",
                  )}
                  style={{
                    backgroundColor: semantic.dark,
                    boxShadow: isActiveRow ? `0 0 10px ${semantic.dark}` : undefined,
                  }}
                />
                <span
                  data-pmx-effort-badge-color="true"
                  className={cn(
                    "text-2xs tracking-tight tabular-nums transition-opacity",
                    isActiveRow
                      ? "font-bold opacity-100"
                      : mapping
                        ? "font-semibold opacity-88"
                        : "font-medium opacity-50",
                  )}
                >
                  {meta.label}
                </span>
              </button>

              {/* Recessed monochrome model selector (opens strictly upward, no Unassigned item) */}
              <TierModelSelect
                tierId={tierId}
                tierLabel={meta.label}
                selectedValue={selectedModelVal}
                selectedLabel={selectedModelLabel}
                selectedBrandId={modelBrandId}
                selectedEntry={selectedRecord?.entry ?? mappedEntry ?? null}
                modelMissingInCatalog={modelMissingInCatalog}
                missingModelSlug={mapping?.model ?? null}
                groupedByInstance={groupedByInstance}
                onSelectValue={(nextRaw) => {
                  const decoded = decodeModelValue(nextRaw);
                  if (!decoded) return;
                  const nextEntry = entryByInstanceId.get(decoded.instanceId);
                  const nextReasoning = nextEntry
                    ? resolveModelReasoningChoicesForPicker({
                        driverKind: nextEntry.driverKind,
                        modelSlug: decoded.slug,
                        models: nextEntry.models,
                      })
                    : null;
                  const defaultEffort = nextReasoning
                    ? pickEffortIdForTierRank(nextReasoning, TIER_RANK_BY_ID[tierId])
                    : null;
                  setCustomEffortTierMapping(tierId, {
                    instanceId: decoded.instanceId,
                    model: decoded.slug,
                    effort: defaultEffort,
                  });
                }}
              />

              {/* Recessed monochrome target effort selector (opens strictly upward) */}
              {mapping && reasoning && reasoning.choices.length > 0 ? (
                <TierEffortSelect
                  tierId={tierId}
                  tierLabel={meta.label}
                  value={mapping.effort ?? reasoning.defaultValue ?? reasoning.choices[0]?.id ?? ""}
                  choices={reasoning.choices}
                  onSelectEffort={(nextRaw) => {
                    const nextEffort = nextRaw.trim() || null;
                    setCustomEffortTierMapping(tierId, {
                      ...mapping,
                      effort: nextEffort,
                    });
                  }}
                />
              ) : (
                <span
                  data-custom-effort-tier-effort-none={tierId}
                  className="inline-flex h-7 w-[4.5rem] shrink-0 items-center justify-center rounded-lg border border-[var(--pmx-picker-slot-border)] bg-[var(--pmx-picker-slot-bg)] text-3xs text-muted-foreground/65"
                >
                  {mapping ? gt("Default") : "-"}
                </span>
              )}

              {/* Subtle single-slot clear action revealed on row hover/focus */}
              {mapping ? (
                <button
                  type="button"
                  onClick={() => setCustomEffortTierMapping(tierId, null)}
                  aria-label={gt("Clear {tier}", { tier: meta.label })}
                  className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground/55 opacity-0 transition-all group-focus-within/tier:opacity-100 group-hover/tier:opacity-100 hover:bg-destructive/12 hover:text-destructive focus-visible:opacity-100"
                >
                  <XIcon className="size-3" aria-hidden="true" />
                </button>
              ) : (
                <span className="size-5 shrink-0" aria-hidden="true" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
