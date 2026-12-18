import { Toolbar } from "@base-ui/react/toolbar";
import { type ProviderInstanceId } from "@prismux/core-contracts";
import { memo, useLayoutEffect, useRef, useState } from "react";
import { msg, T, useMessages } from "gt-react";
import { StarIcon } from "lucide-react";
import { ProviderInstanceIcon, isDshProviderInstance } from "./ProviderInstanceIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "../../i18n/messages";
import {
  AgentBrandLogo,
  resolveAcpAgentBrandKey,
  resolveProviderEntryDisplayName,
} from "../../prismux/agentBrand";
import type { ProviderComplianceBlock } from "../../prismux/SubscriptionRiskWaiverSection";
import {
  isProviderInstancePickerReady,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";

function resolveCanonicalEntryLabel(entry: ProviderInstanceEntry): string {
  return resolveProviderEntryDisplayName(entry);
}

function describeUnavailableInstance(
  entry: ProviderInstanceEntry,
  resolve: MessageResolver,
): string {
  const label = resolveCanonicalEntryLabel(entry);
  // An unavailable instance (a driver this build lacks or the policy leaves out) says why instead.
  if ((!entry.enabled && entry.isAvailable) || entry.status === "disabled") {
    return resolve(msg("{label}: Disabled in settings.", { label }));
  }
  if (entry.status === "ready" && entry.isAvailable) {
    return label;
  }
  const message = entry.snapshot.message?.trim();
  if (message) {
    return resolve(
      entry.status === "error"
        ? msg("{label}: Unavailable. {message}", { label, message })
        : entry.status === "warning"
          ? msg("{label}: Limited. {message}", { label, message })
          : msg("{label}: Not ready. {message}", { label, message }),
    );
  }
  return resolve(
    entry.status === "error"
      ? msg("{label}: Unavailable.", { label })
      : entry.status === "warning"
        ? msg("{label}: Limited.", { label })
        : msg("{label}: Not ready.", { label }),
  );
}

const PICKER_TOOLTIP_SIDE = "left" as const;
const PICKER_TOOLTIP_SIDE_OFFSET = 8;

export const ModelPickerSidebar = memo(function ModelPickerSidebar(props: {
  selectedInstanceId: ProviderInstanceId | "favorites";
  onSelectInstance: (instanceId: ProviderInstanceId | "favorites") => void;
  onFocusSearch: () => void;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  showFavorites?: boolean;
  /** Compact logo-only vertical Harness rail used in the unified composer model picker. */
  agentScoped?: boolean;
  /** Omits outer border/width when hosted inside the unified 3-zone left column wrapper. */
  embeddedInRail?: boolean;
  /** Visually dims the Harness rail and hides active highlight/bar when Custom Effort Group is open. */
  dimmed?: boolean;
  disabledInstanceIds?: ReadonlySet<ProviderInstanceId>;
  selectableUnavailableInstanceIds?: ReadonlySet<ProviderInstanceId>;
  getDisabledInstanceTooltip?: (entry: ProviderInstanceEntry) => string;
  getProviderComplianceBlock?: (entry: ProviderInstanceEntry) => ProviderComplianceBlock | null;
}) {
  const m = useMessages();
  const handleSelect = (instanceId: ProviderInstanceId | "favorites") => {
    props.onSelectInstance(instanceId);
  };
  const agentScoped = props.agentScoped === true;
  const showFavorites = agentScoped ? false : (props.showFavorites ?? true);
  const [hoveredInstanceId, setHoveredInstanceId] = useState<ProviderInstanceId | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement>(null);
  const [selectedIndicatorTop, setSelectedIndicatorTop] = useState<number | null>(null);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- reads the selected provider item's DOM offset to position the selection indicator
  useLayoutEffect(() => {
    const content = sidebarContentRef.current;
    if (!content) {
      return;
    }
    const selectedItem = Array.from(
      content.querySelectorAll<HTMLElement>("[data-model-picker-provider]"),
    ).find((item) => item.dataset.modelPickerProvider === props.selectedInstanceId);
    if (props.dimmed || props.embeddedInRail) {
      setSelectedIndicatorTop(null);
      if (!props.dimmed && selectedItem) {
        selectedItem.scrollIntoView?.({ block: "nearest" });
      }
      return;
    }
    if (!selectedItem) {
      setSelectedIndicatorTop(null);
      return;
    }
    setSelectedIndicatorTop(selectedItem.offsetTop + selectedItem.offsetHeight / 2 - 10);
    selectedItem.scrollIntoView?.({ block: "nearest" });
  }, [
    props.dimmed,
    props.embeddedInRail,
    props.instanceEntries,
    props.selectedInstanceId,
    showFavorites,
  ]);

  return (
    <Toolbar.Root
      className={cn(
        props.embeddedInRail
          ? "min-h-0 flex-1 w-full overflow-hidden"
          : "w-11 shrink-0 overflow-hidden border-r border-border/70",
        !props.embeddedInRail && (agentScoped ? "bg-muted/20" : "bg-muted/30"),
      )}
      data-model-picker-sidebar="true"
      data-model-picker-sidebar-dimmed={props.dimmed ? "true" : undefined}
      data-model-picker-agent-switcher-list={agentScoped ? "true" : undefined}
      aria-label={m(msg("Providers"))}
      orientation="vertical"
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "ArrowRight") {
          event.preventDefault();
          props.onFocusSearch();
          return;
        }
      }}
    >
      <div className="h-full overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <div
          ref={sidebarContentRef}
          className="relative flex min-h-full flex-col items-center gap-1 p-1.5"
        >
          {selectedIndicatorTop !== null && !props.dimmed && !props.embeddedInRail ? (
            <div
              data-model-picker-selected-indicator="true"
              className="pointer-events-none absolute top-0 left-0.5 z-10 h-5 w-0.75 rounded-full bg-foreground/80 transition-transform duration-150 ease-out will-change-transform"
              style={{ transform: `translate3d(0, ${selectedIndicatorTop}px, 0)` }}
            />
          ) : null}
          {showFavorites ? (
            <>
              <div
                className="relative flex w-full justify-center"
                data-model-picker-provider="favorites"
              >
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Toolbar.Button
                        className={cn(
                          "relative isolate flex w-full cursor-pointer aspect-square items-center justify-center rounded-md transition-colors hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                        )}
                        onClick={() => handleSelect("favorites")}
                        type="button"
                        aria-label={m(msg("Favorites"))}
                        aria-pressed={props.selectedInstanceId === "favorites"}
                      >
                        <StarIcon className="size-5 fill-current shrink-0" aria-hidden />
                      </Toolbar.Button>
                    }
                  />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    <T>Favorites</T>
                  </TooltipPopup>
                </Tooltip>
              </div>
              <div className="border-b border-border/70" aria-hidden="true" />
            </>
          ) : null}

          {props.instanceEntries.map((entry) => {
            const isUnavailable = !isProviderInstancePickerReady(entry);
            const isContextDisabled = props.disabledInstanceIds?.has(entry.instanceId) ?? false;
            const complianceBlock = props.getProviderComplianceBlock?.(entry) ?? null;
            const isComplianceBlocked = complianceBlock !== null;
            const unavailableSelectionIsReachable =
              props.selectableUnavailableInstanceIds?.has(entry.instanceId) ?? false;
            const isDisabled =
              (isUnavailable && !unavailableSelectionIsReachable) || isContextDisabled;
            const isSelected = !props.dimmed && props.selectedInstanceId === entry.instanceId;
            const isHovered = hoveredInstanceId === entry.instanceId;
            const showInstanceBadge = shouldShowInstanceBadge(entry, props.instanceEntries);

            const canonicalLabel = resolveCanonicalEntryLabel(entry);
            const tooltip = isComplianceBlocked
              ? (complianceBlock.tooltip ?? `${canonicalLabel} · ${complianceBlock.badgeText}`)
              : isUnavailable
                ? describeUnavailableInstance(entry, m)
                : isContextDisabled
                  ? (props.getDisabledInstanceTooltip?.(entry) ?? canonicalLabel)
                  : canonicalLabel;

            const button = (
              <Toolbar.Button
                className={cn(
                  "relative isolate flex cursor-pointer items-center justify-center rounded-lg transition-all duration-150 hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none",
                  props.embeddedInRail ? "size-9.5" : "w-full aspect-square",
                  props.dimmed &&
                    !isDisabled &&
                    !isComplianceBlocked &&
                    "opacity-35 grayscale hover:opacity-90 hover:grayscale-0",
                  !props.dimmed &&
                    agentScoped &&
                    !isDisabled &&
                    !isComplianceBlocked &&
                    isSelected &&
                    "bg-foreground/[0.09] ring-1 ring-inset ring-foreground/[0.16]",
                  !props.dimmed &&
                    agentScoped &&
                    !isDisabled &&
                    !isComplianceBlocked &&
                    !isSelected &&
                    "opacity-75 hover:opacity-100",
                  isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
                  !isDisabled &&
                    isComplianceBlocked &&
                    "opacity-55 ring-1 ring-inset ring-destructive/80 hover:bg-destructive/10 hover:opacity-85",
                )}
                data-model-picker-agent-chip={agentScoped ? entry.instanceId : undefined}
                data-provider-accent-color={entry.accentColor}
                data-model-picker-provider-blocked={isComplianceBlocked ? "true" : undefined}
                onClick={() => !isDisabled && handleSelect(entry.instanceId)}
                onMouseEnter={() => setHoveredInstanceId(entry.instanceId)}
                onMouseLeave={() =>
                  setHoveredInstanceId((current) => (current === entry.instanceId ? null : current))
                }
                onFocus={() => setHoveredInstanceId(entry.instanceId)}
                onBlur={() =>
                  setHoveredInstanceId((current) => (current === entry.instanceId ? null : current))
                }
                disabled={isDisabled}
                focusableWhenDisabled={!isDisabled}
                aria-pressed={isSelected}
                type="button"
                aria-label={
                  isComplianceBlocked || isUnavailable || isContextDisabled
                    ? tooltip
                    : canonicalLabel
                }
              >
                {agentScoped ? (
                  <AgentBrandLogo
                    provider={
                      isDshProviderInstance({
                        driverKind: entry.driverKind,
                        displayName: entry.displayName,
                        acpRegistryAgentId: entry.acpRegistryAgentId,
                        instanceId: entry.instanceId,
                      })
                        ? "dsh"
                        : entry.driverKind === "acpRegistry"
                          ? (resolveAcpAgentBrandKey({
                              agentId: entry.acpRegistryAgentId,
                              instanceId: entry.instanceId,
                              displayName: entry.displayName,
                            }) ??
                            (entry.acpRegistryAgentId || entry.displayName || entry.instanceId))
                          : entry.driverKind
                    }
                    size={18}
                    {...(isComplianceBlocked ? { className: "grayscale" } : {})}
                  />
                ) : (
                  <ProviderInstanceIcon
                    driverKind={entry.driverKind}
                    displayName={entry.displayName}
                    instanceId={entry.instanceId}
                    accentColor={entry.accentColor}
                    acpRegistryAgentId={entry.acpRegistryAgentId}
                    acpRegistryIconUrl={entry.acpRegistryIconUrl}
                    showBadge={showInstanceBadge}
                    className={cn("size-6 z-30", isComplianceBlocked && "grayscale")}
                    iconClassName="size-5"
                    indicatorBackground={
                      isHovered && !isDisabled
                        ? "var(--muted)"
                        : isSelected
                          ? "var(--background)"
                          : "color-mix(in oklab, var(--muted) 30%, transparent)"
                    }
                    {...(entry.accentColor
                      ? { badgeClassName: "h-3 min-w-3 px-0.5 text-5xs" }
                      : {})}
                  />
                )}
                {isComplianceBlocked ? (
                  <span
                    aria-hidden="true"
                    data-model-picker-provider-blocked-dot="true"
                    className="pointer-events-none absolute top-0.5 right-0.5 z-40 size-2 rounded-full bg-destructive ring-2 ring-background"
                  />
                ) : null}
              </Toolbar.Button>
            );

            const trigger = isDisabled ? (
              <span className="relative flex w-full justify-center">{button}</span>
            ) : (
              button
            );

            return (
              <div
                key={entry.instanceId}
                className="relative flex w-full justify-center"
                data-model-picker-provider={entry.instanceId}
              >
                <Tooltip>
                  <TooltipTrigger render={trigger} />
                  <TooltipPopup
                    side={PICKER_TOOLTIP_SIDE}
                    sideOffset={PICKER_TOOLTIP_SIDE_OFFSET}
                    align="center"
                  >
                    {tooltip}
                  </TooltipPopup>
                </Tooltip>
              </div>
            );
          })}
        </div>
      </div>
    </Toolbar.Root>
  );
});
