import { T, useGT, useLocale, useMessages } from "gt-react";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ProviderInstanceId,
  type EnvironmentId,
  type ProviderDriverKind,
  type ResolvedKeybindingsConfig,
  type ServerSettings,
} from "@prismux/core-contracts";
import { resolveSelectableModel } from "@prismux/core-shared/model";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  formatProviderUpdateRequiredNotice,
  providerUpdateChannelLags,
} from "@prismux/client-runtime/providerUpdateRequiredModels";
import { groupModelsBySubProvider } from "@prismux/client-runtime/providerSubProviders";
import { useNavigate } from "@tanstack/react-router";
import {
  memo,
  useState,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { AlertTriangleIcon, ChevronRightIcon, LayersIcon } from "lucide-react";
import {
  AgentBrandLogo,
  resolveAcpAgentBrandKey,
  resolveProviderEntryDisplayName,
} from "../../prismux/agentBrand";
import type { ProviderComplianceBlock } from "../../prismux/SubscriptionRiskWaiverSection";
import {
  MODEL_PICKER_VISIBLE_MODEL_LIMIT,
  computeHarnessAnchorScrollTop,
  orderModelOptionsByPreference,
  orderProviderInstanceEntries,
  resolveActiveHarnessFromScroll,
  resolveModelRowBrandId,
  type HarnessSectionOffset,
} from "./ProviderModelPicker.logic";
import { ModelListRow } from "./ModelListRow";
import { ModelPickerSidebar } from "./ModelPickerSidebar";
import { CustomEffortGroupView } from "./CustomEffortGroupView";
import {
  countConfiguredCustomEffortTiers,
  useCustomEffortGroupConfig,
  type CustomEffortTierId,
} from "./customEffortGroupStore";
import { ProviderInstanceIcon, isDshProviderInstance } from "./ProviderInstanceIcon";
import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";
import { getProviderStatusMessage, hasProviderSetup } from "./ProviderStatusBanner";
import {
  modelPickerLegacySectionKey,
  modelPickerModelKey,
  modelPickerSubProviderSectionKey,
  parseModelPickerLegacySectionKey,
  parseModelPickerModelKey,
} from "./modelPickerKeys";
import { rankModelPickerSearch } from "@prismux/client-runtime/model-search";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxListVirtualized,
} from "../ui/combobox";
import { ModelEsque, getDisplayModelName } from "./providerIconUtils";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { registerModelPickerContent } from "../../modelPickerVisibility";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../../state/server";
import { resolveShortcutCommand } from "../../keybindings";
import {
  useEnvironmentModelPreferences,
  useToggleEnvironmentModelFavorite,
} from "~/hooks/useSettings";
import { announce } from "~/lib/announce";
import { cn } from "~/lib/utils";
import { getVirtualizedScrollFadeClassName } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipProvider, TooltipTrigger } from "../ui/tooltip";
import { InlineButton } from "../ui/button";
import { Badge } from "../ui/badge";
import {
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  shouldShowInstanceBadge,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { providerModelKey, sortProviderModelItems } from "../../modelOrdering";
import { hasRuntimeModelCatalog } from "../../providerModels";

type ModelPickerItem = {
  slug: string;
  name: string;
  shortName?: string;
  subProvider?: string;
  badge?: "new";
  instanceId: ProviderInstanceId;
  driverKind: ProviderDriverKind;
  instanceDisplayName: string;
  instanceAccentColor?: string | undefined;
  acpRegistryAgentId?: string | undefined;
  acpRegistryIconUrl?: string | undefined;
  continuationGroupKey?: string | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

interface LegacySectionGroup {
  readonly key: string;
  readonly instanceId: ProviderInstanceId;
  readonly currentModels: ReadonlyArray<ModelPickerItem>;
  readonly legacyModels: ReadonlyArray<ModelPickerItem>;
  readonly isExpanded: boolean;
}

interface SubProviderSectionItem {
  readonly key: string;
  readonly name: string;
  readonly unavailableReason: string | undefined;
  readonly models: ReadonlyArray<ModelPickerItem>;
  readonly isExpanded: boolean;
}

interface SubProviderSectionGroup {
  readonly ungrouped: ReadonlyArray<ModelPickerItem>;
  readonly sections: ReadonlyArray<SubProviderSectionItem>;
}

interface ContinuousHarnessSection {
  readonly entry: ProviderInstanceEntry;
  readonly itemKeys: ReadonlyArray<string>;
  readonly models: ReadonlyArray<ModelPickerItem>;
  readonly legacySection: LegacySectionGroup | null;
  readonly subProviderSections: SubProviderSectionGroup | null;
}

interface LockedHarnessScrollTarget {
  readonly instanceId: ProviderInstanceId;
  readonly targetScrollTop: number;
}

interface ContinuousScrollSyncController {
  jumpToHarness: (
    viewport: HTMLElement,
    instanceId: ProviderInstanceId,
    onFadeChange: (top: boolean, bottom: boolean) => void,
  ) => boolean;
  scheduleScrollSync: (
    viewport: HTMLElement,
    onActiveHarness: (instanceId: ProviderInstanceId) => void,
    onFadeChange: (top: boolean, bottom: boolean) => void,
  ) => void;
  clearLockedTarget: () => void;
  updateFades: (
    viewport: HTMLElement,
    onFadeChange: (top: boolean, bottom: boolean) => void,
  ) => void;
  dispose: () => void;
}

function computeUnscaledOffsetTop(element: HTMLElement, ancestor: HTMLElement): number {
  let offset = 0;
  let current: HTMLElement | null = element;
  while (current && current !== ancestor) {
    offset += current.offsetTop;
    current = current.offsetParent instanceof HTMLElement ? current.offsetParent : null;
  }
  if (current === ancestor) {
    return offset;
  }
  const ancestorTop = ancestor.getBoundingClientRect().top;
  return Math.round(element.getBoundingClientRect().top - ancestorTop + ancestor.scrollTop);
}

function measureHarnessSections(viewport: HTMLElement): ReadonlyArray<HarnessSectionOffset> {
  const dividers = viewport.querySelectorAll<HTMLElement>("[data-model-picker-harness-divider]");
  if (dividers.length === 0) return [];
  const sections: HarnessSectionOffset[] = [];
  dividers.forEach((divider, index) => {
    const instanceId = divider.dataset.modelPickerHarnessDivider as ProviderInstanceId | undefined;
    if (!instanceId) return;
    const rawTop = computeUnscaledOffsetTop(divider, viewport);
    sections.push({
      instanceId,
      top: index === 0 ? 0 : Math.max(0, rawTop - 4),
    });
  });
  return sections;
}

/** Module-level rAF scroll-sync controller keeping mutable DOM state outside React render. */
function createContinuousScrollSyncController(): ContinuousScrollSyncController {
  let frameId = 0;
  let lockedTarget: LockedHarnessScrollTarget | null = null;
  let lastTopFade = false;
  let lastBottomFade = false;

  const syncFades = (
    viewport: HTMLElement,
    onFadeChange: (top: boolean, bottom: boolean) => void,
  ) => {
    const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const nextTop = viewport.scrollTop > 2;
    const nextBottom = maxScrollTop > 2 && viewport.scrollTop < maxScrollTop - 2;
    if (nextTop !== lastTopFade || nextBottom !== lastBottomFade) {
      lastTopFade = nextTop;
      lastBottomFade = nextBottom;
      onFadeChange(nextTop, nextBottom);
    }
  };

  return {
    jumpToHarness(viewport, instanceId, onFadeChange) {
      const sections = measureHarnessSections(viewport);
      const target = sections.find((section) => section.instanceId === instanceId);
      if (!target) return false;
      const targetScrollTop = computeHarnessAnchorScrollTop({
        sectionTop: target.top,
        totalHeight: viewport.scrollHeight,
        viewportHeight: viewport.clientHeight,
      });
      lockedTarget = { instanceId, targetScrollTop };
      viewport.scrollTop = targetScrollTop;
      syncFades(viewport, onFadeChange);
      return true;
    },
    scheduleScrollSync(viewport, onActiveHarness, onFadeChange) {
      if (frameId !== 0) return;
      const run = () => {
        frameId = 0;
        syncFades(viewport, onFadeChange);
        const sections = measureHarnessSections(viewport);
        if (sections.length === 0) return;
        const active = resolveActiveHarnessFromScroll({
          sections,
          scrollTop: viewport.scrollTop,
          totalHeight: viewport.scrollHeight,
          viewportHeight: viewport.clientHeight,
          lockedTarget,
        });
        if (lockedTarget && Math.abs(viewport.scrollTop - lockedTarget.targetScrollTop) > 4) {
          lockedTarget = null;
        }
        if (active) {
          onActiveHarness(active);
        }
      };
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        frameId = window.requestAnimationFrame(run);
      } else {
        run();
      }
    },
    clearLockedTarget() {
      lockedTarget = null;
    },
    updateFades(viewport, onFadeChange) {
      syncFades(viewport, onFadeChange);
    },
    dispose() {
      if (
        frameId !== 0 &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(frameId);
      }
      frameId = 0;
      lockedTarget = null;
    },
  };
}

function scrollModelPickerItemIntoView(viewport: HTMLElement | null, itemKey: string): void {
  if (!viewport) return;
  const rows = viewport.querySelectorAll<HTMLElement>("[data-model-picker-item-key]");
  for (const row of rows) {
    if (row.dataset.modelPickerItemKey === itemKey) {
      row.scrollIntoView({ block: "nearest" });
      return;
    }
  }
}

export function resolveModelPickerSelectedModel(input: {
  driverKind: ProviderDriverKind | undefined;
  model: string;
  options: ReadonlyArray<ModelEsque>;
}) {
  if (input.driverKind === "antigravity" && input.model === ANTIGRAVITY_DEFAULT_MODEL) {
    const availableModels = input.options.filter(
      (option) => option.slug !== ANTIGRAVITY_DEFAULT_MODEL && !option.isUnavailable,
    );
    return (
      availableModels.find((option) => option.aliases?.includes(ANTIGRAVITY_DEFAULT_MODEL)) ??
      availableModels.find((option) => option.isDefault)
    );
  }
  return input.options.find((option) => option.slug === input.model);
}

function shouldIncludeModelPickerOption(input: {
  readonly entry: ProviderInstanceEntry;
  readonly option: ModelEsque;
  readonly activeInstanceId: ProviderInstanceId;
  readonly activeModel: string;
}): boolean {
  if (input.entry.driverKind === "antigravity" && input.option.slug === ANTIGRAVITY_DEFAULT_MODEL) {
    return false;
  }
  if (isProviderInstancePickerReady(input.entry)) return true;
  return (
    input.entry.enabled &&
    hasRuntimeModelCatalog(input.entry.driverKind) &&
    input.entry.instanceId === input.activeInstanceId &&
    input.option.slug === input.activeModel &&
    input.option.isUnavailable === true
  );
}

function shouldOfferModelPickerSetup(
  entry: ProviderInstanceEntry,
  options: ReadonlyArray<ModelEsque>,
): boolean {
  return (
    entry.enabled &&
    entry.status !== "disabled" &&
    hasProviderSetup(entry.snapshot) &&
    (!isProviderInstancePickerReady(entry) ||
      !entry.installed ||
      entry.snapshot.auth.status === "unauthenticated" ||
      !options.some((option) => !option.isUnavailable))
  );
}

function adjacentModelPickerProvider(input: {
  entries: ReadonlyArray<ProviderInstanceEntry>;
  selectedInstanceId: ProviderInstanceId | "favorites";
  direction: 1 | -1;
  includeFavorites: boolean;
  disabledInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
  selectableUnavailableInstanceIds: ReadonlySet<ProviderInstanceId> | undefined;
}) {
  const providers: Array<ProviderInstanceId | "favorites"> = [
    ...(input.includeFavorites ? (["favorites"] as const) : []),
    ...input.entries
      .filter(
        (entry) =>
          !input.disabledInstanceIds?.has(entry.instanceId) &&
          (isProviderInstancePickerReady(entry) ||
            input.selectableUnavailableInstanceIds?.has(entry.instanceId)),
      )
      .map((entry) => entry.instanceId),
  ];
  if (providers.length === 0) return input.selectedInstanceId;
  const index = providers.indexOf(input.selectedInstanceId);
  return providers[
    index < 0
      ? input.direction === 1
        ? 0
        : providers.length - 1
      : (index + input.direction + providers.length) % providers.length
  ]!;
}

const noModelPickerServerSettingsAtom = Atom.make<ServerSettings | null>(null);
/** Fixed 8-row single-line viewport height (`316px` at 16px root font-size). */
const MODEL_LIST_EIGHT_ROW_HEIGHT_CSS = "min(19.75rem, 56vh)";

function HarnessDividerIcon({ entry }: { entry: ProviderInstanceEntry }) {
  const brandKey = isDshProviderInstance({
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
        }) ?? null)
      : entry.driverKind;
  if (brandKey) {
    return (
      <AgentBrandLogo
        provider={brandKey}
        size={14}
        className="shrink-0"
        iconClassName="text-muted-foreground"
      />
    );
  }
  return (
    <ProviderInstanceIcon
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      instanceId={entry.instanceId}
      accentColor={entry.accentColor}
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      className="size-3.5 shrink-0"
      iconClassName="size-3.5"
      indicatorBackground="var(--popover)"
    />
  );
}

function ModelPickerProviderNotices({
  setupEntries,
  updateRequiredNotices,
  emptyLabel,
  onRequestClose,
  onOpenProviderSetup,
}: {
  setupEntries: ReadonlyArray<ProviderInstanceEntry>;
  emptyLabel: string;
  updateRequiredNotices: ReadonlyArray<{
    instanceId: ProviderInstanceId;
    notice: string;
    canUpdateInSettings: boolean;
  }>;
  onRequestClose: (() => void) | undefined;
  onOpenProviderSetup: ((instanceId: ProviderInstanceId) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  return (
    <>
      {setupEntries.length > 0 ? (
        <div className="max-h-44 shrink-0 overflow-y-auto border-t border-border/70 p-2">
          {setupEntries.map((entry) => (
            <div key={entry.instanceId} className="px-1 py-1.5 text-xs leading-snug">
              <p className="line-clamp-3 text-muted-foreground">
                {getProviderStatusMessage(entry.snapshot, messages)}
              </p>
              <InlineButton
                className="mt-1"
                onClick={() => {
                  onRequestClose?.();
                  onOpenProviderSetup?.(entry.instanceId);
                }}
              >
                {setupEntries.length > 1
                  ? gt("Set up {provider}", { provider: entry.displayName })
                  : gt("Open provider setup")}
              </InlineButton>
            </div>
          ))}
        </div>
      ) : (
        <ComboboxEmpty className="empty:h-0">{emptyLabel}</ComboboxEmpty>
      )}
      {updateRequiredNotices.map(({ instanceId, notice, canUpdateInSettings }) => (
        <p
          key={instanceId}
          className="shrink-0 border-t border-border/70 px-3 py-2 text-xs leading-snug text-muted-foreground"
        >
          {notice}
          {canUpdateInSettings ? (
            <>
              {" "}
              <InlineButton
                onClick={() => {
                  onRequestClose?.();
                  void navigate({ to: "/settings/providers" });
                }}
              >
                <T>Provider settings</T>
              </InlineButton>
            </>
          ) : null}
        </p>
      ))}
    </>
  );
}

function ModelPickerList({
  viewportRef,
  itemKeys,
  continuousSections,
  agentScoped = false,
  fillHeight = false,
  fixedFiveRowHeight = false,
  showTopScrollFade,
  showBottomScrollFade,
  onScroll,
  onUserScrollIntent,
  renderItem,
}: {
  viewportRef: RefObject<HTMLDivElement | null>;
  itemKeys: ReadonlyArray<string>;
  continuousSections: ReadonlyArray<ContinuousHarnessSection> | null;
  agentScoped?: boolean;
  /** True when mounted inside a fixed-height parent (e.g. docked side-by-side effort column). */
  fillHeight?: boolean;
  /** Locks the list viewport to exactly 5 single-line rows so height never jumps across harnesses. */
  fixedFiveRowHeight?: boolean;
  showTopScrollFade: boolean;
  showBottomScrollFade: boolean;
  onScroll: () => void;
  onUserScrollIntent: () => void;
  renderItem: (props: { item: string; index: number }) => ReactNode;
}) {
  if (itemKeys.length === 0) {
    return fixedFiveRowHeight && !fillHeight ? (
      <div
        ref={viewportRef}
        data-model-picker-scroll-viewport="true"
        data-model-picker-list-mode="empty"
        data-model-picker-list-count={0}
        style={{ height: MODEL_LIST_EIGHT_ROW_HEIGHT_CSS }}
        className="relative min-h-0 shrink-0 overflow-hidden"
      />
    ) : (
      <div className="h-0 overflow-hidden" />
    );
  }

  const isNaturalSmallList =
    !fillHeight &&
    !fixedFiveRowHeight &&
    continuousSections === null &&
    itemKeys.length <= MODEL_PICKER_VISIBLE_MODEL_LIMIT;

  const heightStyle =
    fillHeight || isNaturalSmallList ? undefined : { height: MODEL_LIST_EIGHT_ROW_HEIGHT_CSS };

  const itemIndexByKey = new Map<string, number>(itemKeys.map((key, idx) => [key, idx]));

  return (
    <div
      ref={viewportRef}
      data-model-picker-scroll-viewport="true"
      data-model-picker-list-mode={
        continuousSections !== null ? "continuous" : isNaturalSmallList ? "natural" : "scrollable"
      }
      data-model-picker-list-count={itemKeys.length}
      style={heightStyle}
      onScroll={onScroll}
      onWheel={onUserScrollIntent}
      onTouchMove={onUserScrollIntent}
      className={cn(
        "relative min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain scrollbar-gutter-stable",
        fillHeight ? "flex-1" : "shrink-0",
        getVirtualizedScrollFadeClassName({
          top: showTopScrollFade,
          bottom: showBottomScrollFade,
        }),
      )}
    >
      <ComboboxListVirtualized className="h-auto w-full min-w-0">
        <div className={cn("flex flex-col gap-0.5 py-0.5", agentScoped ? "px-0.5" : "px-1")}>
          {continuousSections !== null
            ? continuousSections.map((section, sectionIndex) => (
                <div key={section.entry.instanceId} className="flex flex-col gap-0.5">
                  <div
                    role="presentation"
                    aria-hidden="true"
                    data-model-picker-harness-divider={section.entry.instanceId}
                    className={cn(
                      "flex h-7 select-none items-center gap-1.5 px-2 text-2xs font-medium text-muted-foreground",
                      sectionIndex > 0 && "mt-1",
                    )}
                  >
                    <HarnessDividerIcon entry={section.entry} />
                    <span className="shrink-0 truncate">
                      {resolveProviderEntryDisplayName(section.entry)}
                    </span>
                    <span className="h-px flex-1 bg-border/60" />
                  </div>
                  {section.itemKeys.map((itemKey) => {
                    const index = itemIndexByKey.get(itemKey) ?? 0;
                    return (
                      <div key={itemKey} className="w-full">
                        {renderItem({ item: itemKey, index })}
                      </div>
                    );
                  })}
                </div>
              ))
            : itemKeys.map((item, index) => (
                <div key={item} className="w-full">
                  {renderItem({ item, index })}
                </div>
              ))}
        </div>
      </ComboboxListVirtualized>
    </div>
  );
}

// Capture gives picker shortcuts priority over the composer.
function WindowKeyDownListener({ onKeyDown }: { onKeyDown: (event: KeyboardEvent) => void }) {
  const handleKeyDown = useEffectEvent(onKeyDown);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes a capture-phase window keydown listener for the picker's lifetime
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => {
      window.removeEventListener("keydown", listener, true);
    };
  }, []);
  return null;
}

export const ModelPickerContent = memo(function ModelPickerContent(props: {
  environmentId: EnvironmentId | null;
  /** Keeps the open provider tab's catalog fresh for this directory. */
  workspaceCwd?: string | null;
  activeInstanceId: ProviderInstanceId;
  model: string;
  selectedModels?: ReadonlyArray<{ instanceId: ProviderInstanceId; model: string }>;
  onToggleModel?: (instanceId: ProviderInstanceId, model: string) => void;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  instanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings?: ResolvedKeybindingsConfig;
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<ModelEsque>>;
  terminalOpen: boolean;
  onRequestClose?: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  getModelDisabledReason?: (instanceId: ProviderInstanceId, model: string) => string | null;
  getProviderComplianceBlock?: (entry: ProviderInstanceEntry) => ProviderComplianceBlock | null;
  onInstanceModelChange: (instanceId: ProviderInstanceId, model: string) => void;
  /** The owning popup moves focus here when it opens (its `initialFocus`). */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Sits beside an effort column: fills the shared row, and stacks above it on narrow screens. */
  docked?: boolean;
  /** Stacked Orca-style single-column popover with reasoning slider & speed row below. */
  unifiedLayout?: boolean;
  /** Unified composer picker mode with compact left Harness rail and continuous cross-harness scrolling. */
  agentScoped?: boolean;
  /** Whether the top-left Custom Effort Group editor view is currently shown. */
  customGroupViewOpen?: boolean;
  onToggleCustomGroupView?: () => void;
  onCloseCustomGroupView?: () => void;
  sliderMode?: "preset" | "model";
  onToggleSliderMode?: () => void;
  onActivateCustomTier?: (tierId: CustomEffortTierId) => void;
  /** Right at the end of the search text moves into the popup's effort column. */
  onFocusEffort?: () => void;
  /** Closes the list column, inside the popup's fixed height. */
  listFooter?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useLocale();
  const isZh = (locale ?? "zh").toLowerCase().startsWith("zh");
  const customEffortConfig = useCustomEffortGroupConfig();
  const hasConfiguredCustomTiers = countConfiguredCustomEffortTiers(customEffortConfig) > 0;
  const isUnifiedComposerRail =
    props.unifiedLayout === true && props.onToggleCustomGroupView !== undefined;
  const isCustomGroupOpen = isUnifiedComposerRail && props.customGroupViewOpen === true;
  const {
    searchInputRef,
    keybindings: providedKeybindings,
    modelOptionsByInstance,
    instanceEntries: rawInstanceEntries,
    getModelDisabledReason,
    getProviderComplianceBlock,
    onInstanceModelChange,
    onToggleModel,
    onRequestClose,
    onOpenProviderSetup,
  } = props;
  const environmentServerSettings = useAtomValue(
    props.environmentId
      ? serverEnvironment.settingsValueAtom(props.environmentId)
      : noModelPickerServerSettingsAtom,
  );
  const instanceEntries = orderProviderInstanceEntries(
    rawInstanceEntries,
    environmentServerSettings?.providerOrder,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const pickerContentRef = useRef<HTMLDivElement>(null);
  const [scrollSyncController] = useState(createContinuousScrollSyncController);
  const [showTopScrollFade, setShowTopScrollFade] = useState(false);
  const [showBottomScrollFade, setShowBottomScrollFade] = useState(false);
  const handleFadeChange = (top: boolean, bottom: boolean) => {
    setShowTopScrollFade(top);
    setShowBottomScrollFade(bottom);
  };
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- publishes this picker's mount to global keydown handlers
  useLayoutEffect(() => registerModelPickerContent(), []);
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- disposes pending scroll-sync rAF frame on unmount
  useEffect(() => () => scrollSyncController.dispose(), [scrollSyncController]);
  const highlightedModelKeyRef = useRef<string | null>(null);
  const pendingJumpInstanceRef = useRef<ProviderInstanceId | null>(null);
  const didInitialAnchorRef = useRef(false);
  const { favorites, providerModelPreferences } = useEnvironmentModelPreferences(
    props.environmentId,
  );
  const activeEntry = instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId);
  const activeModel = resolveModelPickerSelectedModel({
    driverKind: activeEntry?.driverKind,
    model: props.model,
    options: modelOptionsByInstance.get(props.activeInstanceId) ?? [],
  });
  const activeModelSlug =
    activeModel?.slug ?? (props.model === ANTIGRAVITY_DEFAULT_MODEL ? "" : props.model);
  const activeModelKey = activeModelSlug
    ? modelPickerModelKey(props.activeInstanceId, activeModelSlug)
    : null;
  const selectedModelKeys = props.selectedModels?.map((selection) => {
    const entry = instanceEntries.find((entry) => entry.instanceId === selection.instanceId);
    const model = resolveModelPickerSelectedModel({
      driverKind: entry?.driverKind,
      model: selection.model,
      options: modelOptionsByInstance.get(selection.instanceId) ?? [],
    });
    return modelPickerModelKey(selection.instanceId, model?.slug ?? selection.model);
  });
  const selectedModelKeySet = new Set(
    selectedModelKeys ?? (activeModelKey ? [activeModelKey] : []),
  );
  const activeInstanceHasSelectableUnavailableModel =
    activeEntry !== undefined &&
    (modelOptionsByInstance.get(props.activeInstanceId) ?? []).some((option) =>
      shouldIncludeModelPickerOption({
        entry: activeEntry,
        option,
        activeInstanceId: props.activeInstanceId,
        activeModel: activeModelSlug,
      }),
    ) &&
    !isProviderInstancePickerReady(activeEntry);
  const activeInstanceNeedsSetup =
    onOpenProviderSetup !== undefined &&
    activeEntry !== undefined &&
    shouldOfferModelPickerSetup(
      activeEntry,
      modelOptionsByInstance.get(props.activeInstanceId) ?? [],
    );
  const agentScoped = props.agentScoped === true;
  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(
    () => {
      if (
        agentScoped ||
        props.lockedProvider !== null ||
        activeInstanceHasSelectableUnavailableModel ||
        activeInstanceNeedsSetup
      ) {
        return props.activeInstanceId;
      }
      const hasPickableFavorite = favorites.some((favorite) => {
        const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);
        return (
          entry !== undefined &&
          (modelOptionsByInstance.get(favorite.provider) ?? []).some(
            (option) =>
              option.slug === favorite.model &&
              shouldIncludeModelPickerOption({
                entry,
                option,
                activeInstanceId: props.activeInstanceId,
                activeModel: activeModelSlug,
              }),
          )
        );
      });
      return hasPickableFavorite ? "favorites" : props.activeInstanceId;
    },
  );
  // In agent-scoped mode, never drift into mixed cross-vendor favorites.
  const effectiveSelectedInstanceId: ProviderInstanceId | "favorites" =
    agentScoped && selectedInstanceId === "favorites" ? props.activeInstanceId : selectedInstanceId;
  const { scanning: workspaceModelsScanning } = useProviderWorkspaceSnapshotRefresh({
    environmentId: props.environmentId,
    gitCwd: props.workspaceCwd ?? null,
    instanceId:
      effectiveSelectedInstanceId === "favorites" ? undefined : effectiveSelectedInstanceId,
  });
  const favoritesSet = new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));
  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(
    () =>
      new Set<ProviderInstanceId>(
        activeModel?.isLegacy &&
          !favoritesSet.has(providerModelKey(props.activeInstanceId, activeModelSlug))
          ? [props.activeInstanceId]
          : [],
      ),
  );
  // The thread's backend opens expanded, so its models show without a click.
  const [expandedSubProviderKeys, setExpandedSubProviderKeys] = useState(
    () =>
      new Set<string>(
        activeModel?.subProvider
          ? [modelPickerSubProviderSectionKey(props.activeInstanceId, activeModel.subProvider)]
          : [],
      ),
  );
  const serverKeybindings = useAtomValue(primaryServerKeybindingsAtom);
  const keybindings = providedKeybindings ?? serverKeybindings;
  const [searchHeight, setSearchHeight] = useState(0);
  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId);

  const focusSearchInput = () => {
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const toggleLegacySection = (instanceId: ProviderInstanceId) => {
    setExpandedLegacyInstances((expanded) => {
      const next = new Set(expanded);
      if (next.has(instanceId)) {
        next.delete(instanceId);
      } else {
        next.add(instanceId);
      }
      return next;
    });
  };

  const toggleSubProviderSection = (key: string) => {
    setExpandedSubProviderKeys((expanded) => {
      const next = new Set(expanded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const complianceBlockByInstance = new Map<ProviderInstanceId, ProviderComplianceBlock>();
  if (getProviderComplianceBlock) {
    for (const entry of instanceEntries) {
      const block = getProviderComplianceBlock(entry);
      if (block) {
        complianceBlockByInstance.set(entry.instanceId, block);
      }
    }
  }

  const handleModelSelect = (
    modelSlug: string,
    instanceId: ProviderInstanceId,
    additive = false,
  ): string | null => {
    const complianceBlock = complianceBlockByInstance.get(instanceId);
    if (complianceBlock) {
      onRequestClose?.();
      complianceBlock.onOpenWaiver();
      return null;
    }
    if (getModelDisabledReason?.(instanceId, modelSlug)) {
      return null;
    }
    const options = modelOptionsByInstance.get(instanceId);
    if (!options) {
      return null;
    }
    const entry = instanceEntries.find((candidate) => candidate.instanceId === instanceId);
    if (!entry) {
      return null;
    }
    const resolvedModel = resolveSelectableModel(entry.driverKind, modelSlug, options);
    if (!resolvedModel) return null;
    if (additive && onToggleModel) {
      onToggleModel(instanceId, resolvedModel);
    } else {
      onInstanceModelChange(instanceId, resolvedModel);
    }
    return resolvedModel;
  };

  const shortcutContext = {
    terminalFocus: false,
    terminalOpen: props.terminalOpen,
    modelPickerOpen: true,
  } as const;
  const lockedProvider = props.lockedProvider;
  const lockedContinuationGroupKey = props.lockedContinuationGroupKey;
  const canOpenProviderSetup = onOpenProviderSetup !== undefined;

  const entryByInstanceId = new Map(instanceEntries.map((entry) => [entry.instanceId, entry]));
  const matchesLockedProvider = (
    entry: Pick<ProviderInstanceEntry, "driverKind" | "continuationGroupKey">,
  ): boolean => {
    if (lockedProvider === null) return true;
    if (entry.driverKind !== lockedProvider) return false;
    if (!lockedContinuationGroupKey) return true;
    return entry.continuationGroupKey === lockedContinuationGroupKey;
  };

  const selectableUnavailableInstanceIds = (() => {
    const instanceIds = new Set<ProviderInstanceId>();
    if (activeInstanceHasSelectableUnavailableModel) {
      instanceIds.add(props.activeInstanceId);
    }
    if (canOpenProviderSetup) {
      for (const entry of instanceEntries) {
        if (
          shouldOfferModelPickerSetup(entry, modelOptionsByInstance.get(entry.instanceId) ?? [])
        ) {
          instanceIds.add(entry.instanceId);
        }
      }
    }
    return instanceIds.size > 0 ? instanceIds : undefined;
  })();

  const flatModels = (() => {
    const out: ModelPickerItem[] = [];
    const seenKeys = new Set<string>();
    for (const entry of instanceEntries) {
      const instanceId = entry.instanceId;
      const rawModels = modelOptionsByInstance.get(instanceId);
      if (!rawModels || rawModels.length === 0) {
        continue;
      }
      const models = orderModelOptionsByPreference(
        rawModels,
        providerModelPreferences[instanceId]?.modelOrder,
      );
      for (const model of models) {
        const key = modelPickerModelKey(instanceId, model.slug);
        if (
          seenKeys.has(key) ||
          !shouldIncludeModelPickerOption({
            entry,
            option: model,
            activeInstanceId: props.activeInstanceId,
            activeModel: activeModelSlug,
          })
        ) {
          continue;
        }
        seenKeys.add(key);
        out.push({
          slug: model.slug,
          name: model.name,
          ...(model.shortName ? { shortName: model.shortName } : {}),
          ...(model.subProvider ? { subProvider: model.subProvider } : {}),
          ...(model.badge ? { badge: model.badge } : {}),
          ...(model.isLegacy ? { isLegacy: true } : {}),
          ...(model.isUnavailable ? { isUnavailable: true } : {}),
          instanceId,
          driverKind: entry.driverKind,
          instanceDisplayName: entry.displayName,
          ...(entry.accentColor ? { instanceAccentColor: entry.accentColor } : {}),
          ...(entry.acpRegistryAgentId ? { acpRegistryAgentId: entry.acpRegistryAgentId } : {}),
          ...(entry.acpRegistryIconUrl ? { acpRegistryIconUrl: entry.acpRegistryIconUrl } : {}),
          ...(entry.continuationGroupKey
            ? { continuationGroupKey: entry.continuationGroupKey }
            : {}),
        });
      }
    }
    return out;
  })();

  const subProvidersByInstance = new Map(
    instanceEntries.flatMap((entry) =>
      entry.snapshot.subProviders?.length
        ? [[entry.instanceId, entry.snapshot.subProviders] as const]
        : [],
    ),
  );
  const isLocked = lockedProvider !== null;
  const isSearching = searchQuery.trim().length > 0;
  const lockedDisabledInstanceIds = (() => {
    if (!isLocked) {
      return undefined;
    }
    const disabled = new Set<ProviderInstanceId>();
    for (const entry of instanceEntries) {
      if (!matchesLockedProvider(entry)) {
        disabled.add(entry.instanceId);
      }
    }
    return disabled;
  })();
  const sidebarInstanceEntries = (() => {
    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);
    if (!isLocked) {
      return enabledEntries;
    }
    const available: ProviderInstanceEntry[] = [];
    const disabled: ProviderInstanceEntry[] = [];
    for (const entry of enabledEntries) {
      if (matchesLockedProvider(entry)) {
        available.push(entry);
      } else {
        disabled.push(entry);
      }
    }
    return [...available, ...disabled];
  })();
  const instanceOrder = instanceEntries.map((entry) => entry.instanceId);
  const switchableScopedEntries = agentScoped
    ? sidebarInstanceEntries.filter(
        (entry) =>
          !lockedDisabledInstanceIds?.has(entry.instanceId) &&
          (isProviderInstancePickerReady(entry) ||
            selectableUnavailableInstanceIds?.has(entry.instanceId)),
      )
    : [];
  const leftRailEntries = agentScoped ? switchableScopedEntries : sidebarInstanceEntries;
  const showSidebar = agentScoped
    ? !isSearching && !isLocked && switchableScopedEntries.length > 1
    : !isSearching && sidebarInstanceEntries.length > 0;

  const keyOfModel = (model: ModelPickerItem) => modelPickerModelKey(model.instanceId, model.slug);

  const buildInstanceSection = (entry: ProviderInstanceEntry): ContinuousHarnessSection | null => {
    const rawInstanceModels = flatModels.filter((m) => m.instanceId === entry.instanceId);
    if (rawInstanceModels.length === 0) return null;
    const sorted = sortProviderModelItems(rawInstanceModels, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: true,
      instanceOrder: [],
    });
    const subProviders = subProvidersByInstance.get(entry.instanceId);
    if (subProviders) {
      const { ungrouped, groups } = groupModelsBySubProvider(
        sorted,
        subProviders,
        (model) => model.subProvider,
      );
      const sections: SubProviderSectionItem[] = groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(entry.instanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      });
      const visible = [
        ...ungrouped,
        ...sections.flatMap((section) => (section.isExpanded ? section.models : [])),
      ];
      const itemKeys = [
        ...ungrouped.map(keyOfModel),
        ...sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOfModel) : []),
        ]),
      ];
      return {
        entry,
        itemKeys,
        models: visible,
        legacySection: null,
        subProviderSections: { ungrouped, sections },
      };
    }

    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of sorted) {
      const isLegacy =
        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    const legacySection: LegacySectionGroup | null =
      legacyModels.length > 0
        ? {
            key: modelPickerLegacySectionKey(entry.instanceId),
            instanceId: entry.instanceId,
            currentModels,
            legacyModels,
            isExpanded: expandedLegacyInstances.has(entry.instanceId),
          }
        : null;
    const visible = legacySection
      ? [
          ...legacySection.currentModels,
          ...(legacySection.isExpanded ? legacySection.legacyModels : []),
        ]
      : sorted;
    const modelKeys = visible.map(keyOfModel);
    return {
      entry,
      itemKeys: legacySection ? [...modelKeys, legacySection.key] : modelKeys,
      models: visible,
      legacySection,
      subProviderSections: null,
    };
  };

  const continuousCandidateEntries = (() => {
    if (isSearching || isLocked || effectiveSelectedInstanceId === "favorites") {
      return [];
    }
    return leftRailEntries.filter(
      (entry) =>
        !lockedDisabledInstanceIds?.has(entry.instanceId) &&
        (isProviderInstancePickerReady(entry) ||
          selectableUnavailableInstanceIds?.has(entry.instanceId)),
    );
  })();

  const allContinuousSections = (() => {
    const out: ContinuousHarnessSection[] = [];
    for (const entry of continuousCandidateEntries) {
      const section = buildInstanceSection(entry);
      if (section) out.push(section);
    }
    return out;
  })();

  const continuousSectionIds = new Set(
    allContinuousSections.map((section) => section.entry.instanceId),
  );
  const isContinuousMode =
    !isSearching &&
    !isLocked &&
    effectiveSelectedInstanceId !== "favorites" &&
    allContinuousSections.length > 1 &&
    continuousSectionIds.has(effectiveSelectedInstanceId);
  const activeContinuousSections = isContinuousMode ? allContinuousSections : null;

  const filteredModels = (() => {
    let result = flatModels;

    if (searchQuery.trim()) {
      const candidates =
        lockedProvider !== null ? result.filter((m) => matchesLockedProvider(m)) : result;
      return rankModelPickerSearch(candidates, searchQuery, (model) => ({
        name: model.name,
        ...(model.shortName ? { shortName: model.shortName } : {}),
        ...(model.subProvider ? { subProvider: model.subProvider } : {}),
        driverKind: model.driverKind,
        providerDisplayName: model.instanceDisplayName,
        isFavorite: favoritesSet.has(providerModelKey(model.instanceId, model.slug)),
      }));
    }

    if (isContinuousMode) {
      return allContinuousSections.flatMap((section) => section.models);
    }

    if (lockedProvider !== null) {
      result = result.filter((m) => matchesLockedProvider(m));
      if (effectiveSelectedInstanceId === "favorites") {
        result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
      } else {
        result = result.filter((m) => m.instanceId === effectiveSelectedInstanceId);
      }
    } else if (effectiveSelectedInstanceId === "favorites") {
      result = result.filter((m) => favoritesSet.has(providerModelKey(m.instanceId, m.slug)));
    } else {
      result = result.filter((m) => m.instanceId === effectiveSelectedInstanceId);
    }

    return sortProviderModelItems(result, {
      favoriteModelKeys: favoritesSet,
      groupFavorites: effectiveSelectedInstanceId !== "favorites",
      instanceOrder: effectiveSelectedInstanceId === "favorites" ? instanceOrder : [],
    });
  })();

  const singleLegacySection: LegacySectionGroup | null = (() => {
    if (isContinuousMode || isSearching || effectiveSelectedInstanceId === "favorites") {
      return null;
    }
    const currentModels: ModelPickerItem[] = [];
    const legacyModels: ModelPickerItem[] = [];
    for (const model of filteredModels) {
      const isLegacy =
        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));
      (isLegacy ? legacyModels : currentModels).push(model);
    }
    if (legacyModels.length === 0) {
      return null;
    }
    return {
      key: modelPickerLegacySectionKey(effectiveSelectedInstanceId),
      instanceId: effectiveSelectedInstanceId,
      currentModels,
      legacyModels,
      isExpanded: expandedLegacyInstances.has(effectiveSelectedInstanceId),
    };
  })();

  // A provider whose models run on several backends, such as fx, lists each
  // backend as a collapsible heading. Search and Favorites stay flat.
  const singleSubProviderSections: SubProviderSectionGroup | null = (() => {
    const subProviders =
      isContinuousMode || isSearching || effectiveSelectedInstanceId === "favorites"
        ? undefined
        : subProvidersByInstance.get(effectiveSelectedInstanceId);
    if (!subProviders || effectiveSelectedInstanceId === "favorites") return null;
    const { ungrouped, groups } = groupModelsBySubProvider(
      filteredModels,
      subProviders,
      (model) => model.subProvider,
    );
    return {
      ungrouped,
      sections: groups.map(({ subProvider, models }) => {
        const key = modelPickerSubProviderSectionKey(effectiveSelectedInstanceId, subProvider.name);
        return {
          key,
          name: subProvider.name,
          unavailableReason: subProvider.unavailableReason,
          models,
          isExpanded: expandedSubProviderKeys.has(key),
        };
      }),
    };
  })();

  const legacySectionByKey = new Map<string, LegacySectionGroup>(
    activeContinuousSections
      ? activeContinuousSections.flatMap((section) =>
          section.legacySection
            ? [[section.legacySection.key, section.legacySection] as const]
            : [],
        )
      : singleLegacySection
        ? [[singleLegacySection.key, singleLegacySection] as const]
        : [],
  );

  const subProviderSectionByKey = new Map<string, SubProviderSectionItem>(
    activeContinuousSections
      ? activeContinuousSections.flatMap((section) =>
          section.subProviderSections
            ? section.subProviderSections.sections.map((sub) => [sub.key, sub] as const)
            : [],
        )
      : (singleSubProviderSections?.sections.map((section) => [section.key, section] as const) ??
          []),
  );

  const visibleModels = (() => {
    if (activeContinuousSections) {
      return activeContinuousSections.flatMap((section) => section.models);
    }
    if (singleSubProviderSections) {
      return [
        ...singleSubProviderSections.ungrouped,
        ...singleSubProviderSections.sections.flatMap((section) =>
          section.isExpanded ? section.models : [],
        ),
      ];
    }
    if (!singleLegacySection) {
      return filteredModels;
    }
    return [
      ...singleLegacySection.currentModels,
      ...(singleLegacySection.isExpanded ? singleLegacySection.legacyModels : []),
    ];
  })();

  const selectedEntry =
    effectiveSelectedInstanceId === "favorites"
      ? undefined
      : entryByInstanceId.get(effectiveSelectedInstanceId);
  const providerSetupEntries =
    !isSearching && canOpenProviderSetup
      ? instanceEntries.filter(
          (entry) =>
            matchesLockedProvider(entry) &&
            shouldOfferModelPickerSetup(
              entry,
              modelOptionsByInstance.get(entry.instanceId) ?? [],
            ) &&
            (selectedEntry
              ? entry.instanceId === selectedEntry.instanceId
              : filteredModels.length === 0),
        )
      : [];

  const updateRequiredNotices = instanceEntries.flatMap((entry) => {
    const shown = isSearching
      ? matchesLockedProvider(entry)
      : entry.instanceId === selectedEntry?.instanceId;
    const notice = shown
      ? formatProviderUpdateRequiredNotice(
          entry.snapshot,
          searchQuery,
          messages,
          locale,
          resolveProviderEntryDisplayName(entry),
        )
      : null;
    return notice
      ? [
          {
            instanceId: entry.instanceId,
            notice,
            canUpdateInSettings: !providerUpdateChannelLags(entry.snapshot, searchQuery),
          },
        ]
      : [];
  });

  const selectedComplianceBlock =
    !isSearching && effectiveSelectedInstanceId !== "favorites"
      ? (complianceBlockByInstance.get(effectiveSelectedInstanceId) ?? null)
      : null;

  const allItemKeys = ((): string[] => [
    ...new Set([
      ...flatModels.map(keyOfModel),
      ...flatModels
        .filter((model) => model.isLegacy)
        .map((model) => modelPickerLegacySectionKey(model.instanceId)),
      ...legacySectionByKey.keys(),
      ...[...subProvidersByInstance].flatMap(([instanceId, subProviders]) =>
        subProviders.map((subProvider) =>
          modelPickerSubProviderSectionKey(instanceId, subProvider.name),
        ),
      ),
    ]),
  ])();

  const filteredItemKeys = ((): string[] => {
    if (activeContinuousSections) {
      return activeContinuousSections.flatMap((section) => section.itemKeys);
    }
    if (singleSubProviderSections) {
      return [
        ...singleSubProviderSections.ungrouped.map(keyOfModel),
        ...singleSubProviderSections.sections.flatMap((section) => [
          section.key,
          ...(section.isExpanded ? section.models.map(keyOfModel) : []),
        ]),
      ];
    }
    const modelKeys = visibleModels.map(keyOfModel);
    // The toggle trails the list, so expanding it reveals older models above it.
    return singleLegacySection ? [...modelKeys, singleLegacySection.key] : modelKeys;
  })();

  const filteredModelByKey = new Map<string, ModelPickerItem>(
    visibleModels.map((model) => [keyOfModel(model), model] as const),
  );

  const badgedInstanceIds = new Set(
    instanceEntries
      .filter((entry) => shouldShowInstanceBadge(entry, instanceEntries))
      .map((entry) => entry.instanceId),
  );

  const handleSelectInstance = (instanceId: ProviderInstanceId | "favorites") => {
    if (isCustomGroupOpen) {
      props.onCloseCustomGroupView?.();
    }
    setSelectedInstanceId(instanceId);
    if (instanceId !== "favorites" && continuousSectionIds.has(instanceId)) {
      const viewport = scrollViewportRef.current;
      if (isContinuousMode && viewport) {
        scrollSyncController.jumpToHarness(viewport, instanceId, handleFadeChange);
      } else {
        pendingJumpInstanceRef.current = instanceId;
      }
    } else {
      scrollSyncController.clearLockedTarget();
    }
    // Focusing the search on touch raises the on-screen keyboard on every provider tap.
    if (window.matchMedia("(pointer: coarse)").matches) return;
    window.requestAnimationFrame(() => {
      focusSearchInput();
    });
  };

  const handleViewportScroll = () => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    if (!isContinuousMode) {
      scrollSyncController.updateFades(viewport, handleFadeChange);
      return;
    }
    scrollSyncController.scheduleScrollSync(
      viewport,
      (activeHarnessId) => {
        setSelectedInstanceId((current) =>
          current === activeHarnessId ? current : activeHarnessId,
        );
      },
      handleFadeChange,
    );
  };

  const handleViewportUserScrollIntent = () => {
    scrollSyncController.clearLockedTarget();
  };

  // Anchor initial active Harness (or pending rail click after clearing search) + refresh fades.
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- positions scrollTop on mount/mode-transition and updates scroll fade edges
  useLayoutEffect(() => {
    const viewport = scrollViewportRef.current;
    if (!viewport) return;
    if (isContinuousMode && filteredItemKeys.length > 0) {
      const jumpTarget =
        pendingJumpInstanceRef.current ??
        (!didInitialAnchorRef.current && effectiveSelectedInstanceId !== "favorites"
          ? effectiveSelectedInstanceId
          : null);
      if (jumpTarget) {
        didInitialAnchorRef.current = true;
        pendingJumpInstanceRef.current = null;
        scrollSyncController.jumpToHarness(viewport, jumpTarget, handleFadeChange);
        return;
      }
    }
    scrollSyncController.updateFades(viewport, handleFadeChange);
  }, [
    effectiveSelectedInstanceId,
    filteredItemKeys.length,
    handleFadeChange,
    isContinuousMode,
    scrollSyncController,
  ]);

  const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      isCommandPaletteOpen()
    ) {
      return;
    }

    const command = resolveShortcutCommand(event, keybindings, {
      platform: navigator.platform,
      context: shortcutContext,
    });
    if (command === "modelPicker.previousProvider" || command === "modelPicker.nextProvider") {
      event.preventDefault();
      event.stopPropagation();
      const next = adjacentModelPickerProvider({
        entries: leftRailEntries,
        selectedInstanceId: effectiveSelectedInstanceId,
        direction: command === "modelPicker.nextProvider" ? 1 : -1,
        includeFavorites: !agentScoped,
        disabledInstanceIds: lockedDisabledInstanceIds,
        selectableUnavailableInstanceIds,
      });
      setSearchQuery("");
      handleSelectInstance(next);
      announce(
        next === "favorites" ? gt("Favorites") : (entryByInstanceId.get(next)?.displayName ?? next),
        "model-picker",
      );
    }
  };

  const fillDockedColumn = props.docked === true && !props.unifiedLayout;
  const fixedFiveRowHeight = !fillDockedColumn && (props.unifiedLayout === true || showSidebar);

  return (
    <TooltipProvider delay={0}>
      <WindowKeyDownListener onKeyDown={onWindowKeyDown} />
      <div
        ref={pickerContentRef}
        className={cn(
          "relative flex flex-col overflow-hidden",
          props.unifiedLayout
            ? "min-h-0 w-full max-w-none flex-1"
            : props.docked
              ? "w-screen max-w-96 max-sm:h-56 max-sm:w-full max-sm:max-w-none"
              : agentScoped
                ? "max-h-[min(32rem,62vh)] w-[min(26rem,calc(100vw-1rem))] min-w-[min(26rem,calc(100vw-1rem))] max-w-[min(26rem,calc(100vw-1rem))]"
                : "max-h-[min(28rem,62vh)] w-[min(26rem,calc(100vw-1rem))] min-w-[min(26rem,calc(100vw-1rem))] max-w-[min(26rem,calc(100vw-1rem))]",
        )}
        style={
          !props.unifiedLayout && !props.docked && isSearching && searchHeight > 0
            ? { minHeight: searchHeight }
            : undefined
        }
        data-model-picker-content="true"
        data-model-picker-agent-scoped={agentScoped ? "true" : undefined}
        data-model-picker-scoped-instance={
          agentScoped && effectiveSelectedInstanceId !== "favorites"
            ? effectiveSelectedInstanceId
            : undefined
        }
      >
        <Combobox<string, boolean>
          inline
          items={allItemKeys}
          filteredItems={filteredItemKeys}
          filter={null}
          autoHighlight
          open
          virtualized
          multiple={onToggleModel !== undefined}
          value={onToggleModel ? [...selectedModelKeySet] : activeModelKey}
          onItemHighlighted={(modelKey, eventDetails) => {
            highlightedModelKeyRef.current = typeof modelKey === "string" ? modelKey : null;
            if (eventDetails.reason === "keyboard" && typeof modelKey === "string") {
              scrollSyncController.clearLockedTarget();
              scrollModelPickerItemIntoView(scrollViewportRef.current, modelKey);
              if (isContinuousMode) {
                const parsedModel = parseModelPickerModelKey(modelKey);
                const parsedLegacy = parseModelPickerLegacySectionKey(modelKey);
                const targetInstanceId = parsedModel?.instanceId ?? parsedLegacy;
                if (targetInstanceId) {
                  setSelectedInstanceId((current) =>
                    current === targetInstanceId ? current : targetInstanceId,
                  );
                }
              }
            }
          }}
          onValueChange={(value, details) => {
            const modelKey = Array.isArray(value)
              ? (value.find((key) => !selectedModelKeySet.has(key)) ??
                [...selectedModelKeySet].find((key) => !value.includes(key)))
              : value;
            if (typeof modelKey !== "string") {
              return;
            }
            const legacyInstanceId = parseModelPickerLegacySectionKey(modelKey);
            if (legacyInstanceId) {
              toggleLegacySection(legacyInstanceId);
              return;
            }
            if (subProviderSectionByKey.has(modelKey)) {
              toggleSubProviderSection(modelKey);
              return;
            }
            const model = parseModelPickerModelKey(modelKey);
            if (model) {
              handleModelSelect(
                model.slug,
                model.instanceId,
                "shiftKey" in details.event && details.event.shiftKey === true,
              );
            }
          }}
        >
          <div
            className={cn(
              "flex min-h-0 flex-1 overflow-hidden",
              isUnifiedComposerRail ? "flex-row bg-transparent" : "flex-col",
              !isUnifiedComposerRail && (agentScoped ? "bg-transparent" : "bg-muted/40"),
            )}
          >
            {isUnifiedComposerRail ? (
              <div
                data-model-picker-unified-rail="true"
                className="flex w-15 shrink-0 flex-col overflow-hidden border-r border-border bg-[var(--pmx-picker-rail-surface)]"
              >
                {/* Top-left flush Mode Cap (60x52px, zero side pill, centered bottom active bar — 1:1 Monolith Console) */}
                <div className="flex h-13 shrink-0 items-stretch border-b border-border">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          data-model-picker-custom-group-trigger="true"
                          data-custom-group-active={isCustomGroupOpen ? "true" : undefined}
                          data-custom-group-persistent={
                            customEffortConfig.persistentEnabled ? "true" : undefined
                          }
                          aria-pressed={isCustomGroupOpen}
                          aria-label={
                            isZh ? "自定义分组（五档思考强度预设）" : "Custom Effort Group"
                          }
                          onClick={() => props.onToggleCustomGroupView?.()}
                          className={cn(
                            "relative flex h-full w-full cursor-pointer flex-col items-center justify-center gap-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            isCustomGroupOpen
                              ? "bg-[var(--pmx-picker-cap-active-bg)] text-foreground"
                              : customEffortConfig.persistentEnabled && hasConfiguredCustomTiers
                                ? "bg-foreground/[0.035] text-foreground/90 hover:bg-foreground/[0.07]"
                                : "text-muted-foreground hover:bg-foreground/[0.055] hover:text-foreground",
                          )}
                        >
                          <LayersIcon className="size-4 shrink-0" aria-hidden="true" />
                          <span
                            className={cn(
                              "leading-none font-bold",
                              isZh
                                ? "text-3xs tracking-wide"
                                : "font-mono text-4xs tracking-wider uppercase",
                            )}
                          >
                            {gt("5-Tier", { $context: "model picker 5-tier cap label" })}
                          </span>
                          {isCustomGroupOpen ? (
                            <span
                              aria-hidden="true"
                              data-custom-group-bottom-bar="true"
                              className="pointer-events-none absolute bottom-0 left-1/2 h-[2.5px] w-7 -translate-x-1/2 rounded-t-full bg-foreground/90"
                            />
                          ) : null}
                          {!isCustomGroupOpen &&
                          customEffortConfig.persistentEnabled &&
                          hasConfiguredCustomTiers ? (
                            <span
                              aria-hidden="true"
                              data-custom-group-persistent-dot="true"
                              className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.75)] dark:bg-emerald-400"
                            />
                          ) : null}
                        </button>
                      }
                    />
                    <TooltipPopup side="left" sideOffset={8} align="center">
                      {isZh
                        ? "自定义分组（Low / Med / High / Max / Ultra 五档模型预设）"
                        : "Custom Effort Group (5-tier model presets)"}
                    </TooltipPopup>
                  </Tooltip>
                </div>

                {/* Middle tall Harness icon rail aligned with 8-row model viewport (dimmed while 5-TIER panel is open) */}
                <div
                  className="flex min-h-0 flex-1 flex-col overflow-hidden"
                  style={{ height: MODEL_LIST_EIGHT_ROW_HEIGHT_CSS }}
                >
                  <ModelPickerSidebar
                    embeddedInRail
                    dimmed={isCustomGroupOpen}
                    selectedInstanceId={effectiveSelectedInstanceId}
                    onSelectInstance={handleSelectInstance}
                    onFocusSearch={focusSearchInput}
                    instanceEntries={
                      leftRailEntries.length > 0 ? leftRailEntries : sidebarInstanceEntries
                    }
                    showFavorites={false}
                    agentScoped={agentScoped}
                    {...(selectableUnavailableInstanceIds
                      ? { selectableUnavailableInstanceIds }
                      : {})}
                    {...(getProviderComplianceBlock ? { getProviderComplianceBlock } : {})}
                    {...(lockedDisabledInstanceIds
                      ? {
                          disabledInstanceIds: lockedDisabledInstanceIds,
                          getDisabledInstanceTooltip: (entry: ProviderInstanceEntry) =>
                            gt(
                              "{provider} is unavailable in this thread. Start a new thread to switch providers.",
                              { provider: entry.displayName },
                            ),
                        }
                      : {})}
                  />
                </div>
              </div>
            ) : null}

            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {isCustomGroupOpen ? (
                <CustomEffortGroupView
                  instanceEntries={instanceEntries}
                  modelOptionsByInstance={modelOptionsByInstance}
                  activeInstanceId={props.activeInstanceId}
                  activeModel={activeModelSlug}
                  lockedProvider={props.lockedProvider}
                  lockedContinuationGroupKey={props.lockedContinuationGroupKey}
                  onBack={() => props.onCloseCustomGroupView?.()}
                  onActivateTier={props.onActivateCustomTier}
                />
              ) : (
                <>
                  {/* Top search bar aligned flush with 5-TIER Mode Cap */}
                  <div
                    className={cn(
                      "relative flex shrink-0 items-center",
                      isUnifiedComposerRail ? "h-13 border-b border-border" : "h-10",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <ComboboxSearchInput
                        ref={searchInputRef}
                        placeholder={gt("Search models...")}
                        value={searchQuery}
                        onChange={(e) => {
                          if (!isSearching) {
                            setSearchHeight(pickerContentRef.current?.offsetHeight ?? 0);
                          }
                          setSearchQuery(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) {
                            (
                              e as typeof e & { preventBaseUIHandler?: () => void }
                            ).preventBaseUIHandler?.();
                            e.stopPropagation();
                            return;
                          }
                          if (
                            (showSidebar || isUnifiedComposerRail) &&
                            !e.altKey &&
                            !e.ctrlKey &&
                            !e.metaKey &&
                            ((e.key === "ArrowLeft" && !e.shiftKey && searchQuery.length === 0) ||
                              (e.key === "Tab" && e.shiftKey))
                          ) {
                            const sidebar = e.currentTarget
                              .closest("[data-model-picker-content]")
                              ?.querySelector("[data-model-picker-sidebar]");
                            const button =
                              sidebar?.querySelector<HTMLButtonElement>(
                                'button[aria-pressed="true"]:not(:disabled)',
                              ) ??
                              sidebar?.querySelector<HTMLButtonElement>("button:not(:disabled)");
                            if (button) {
                              e.preventDefault();
                              e.stopPropagation();
                              button.focus();
                              return;
                            }
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            onRequestClose?.();
                            return;
                          }
                          if (
                            props.onFocusEffort &&
                            e.key === "ArrowRight" &&
                            !e.altKey &&
                            !e.ctrlKey &&
                            !e.metaKey &&
                            !e.shiftKey &&
                            e.currentTarget.selectionStart === searchQuery.length
                          ) {
                            e.preventDefault();
                            e.stopPropagation();
                            const highlighted = highlightedModelKeyRef.current
                              ? parseModelPickerModelKey(highlightedModelKeyRef.current)
                              : null;
                            const pickedNew =
                              highlighted !== null &&
                              highlightedModelKeyRef.current !== activeModelKey &&
                              handleModelSelect(highlighted.slug, highlighted.instanceId) !== null;
                            if (!pickedNew) props.onFocusEffort();
                            return;
                          }
                          if (e.key === "Enter" && highlightedModelKeyRef.current) {
                            (
                              e as typeof e & { preventBaseUIHandler?: () => void }
                            ).preventBaseUIHandler?.();
                            e.preventDefault();
                            e.stopPropagation();
                            const legacyInstanceId = parseModelPickerLegacySectionKey(
                              highlightedModelKeyRef.current,
                            );
                            if (legacyInstanceId) {
                              toggleLegacySection(legacyInstanceId);
                              return;
                            }
                            if (subProviderSectionByKey.has(highlightedModelKeyRef.current)) {
                              toggleSubProviderSection(highlightedModelKeyRef.current);
                              return;
                            }
                            const model = parseModelPickerModelKey(highlightedModelKeyRef.current);
                            if (model) {
                              handleModelSelect(model.slug, model.instanceId, e.shiftKey);
                            }
                            return;
                          }
                          e.stopPropagation();
                        }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onTouchStart={(e) => e.stopPropagation()}
                      />
                    </div>
                  </div>

                  {/* Middle split body: legacy left rail (non-unified) + right 8-row model list */}
                  <div
                    className={cn(
                      "flex min-h-0 flex-1 flex-row overflow-hidden",
                      !isUnifiedComposerRail &&
                        showSidebar &&
                        !fillDockedColumn &&
                        "min-h-[19.75rem]",
                    )}
                  >
                    {!isUnifiedComposerRail && showSidebar && (
                      <ModelPickerSidebar
                        selectedInstanceId={effectiveSelectedInstanceId}
                        onSelectInstance={handleSelectInstance}
                        onFocusSearch={focusSearchInput}
                        instanceEntries={leftRailEntries}
                        showFavorites={!agentScoped}
                        agentScoped={agentScoped}
                        {...(selectableUnavailableInstanceIds
                          ? { selectableUnavailableInstanceIds }
                          : {})}
                        {...(getProviderComplianceBlock ? { getProviderComplianceBlock } : {})}
                        {...(lockedDisabledInstanceIds
                          ? {
                              disabledInstanceIds: lockedDisabledInstanceIds,
                              getDisabledInstanceTooltip: (entry: ProviderInstanceEntry) =>
                                gt(
                                  "{provider} is unavailable in this thread. Start a new thread to switch providers.",
                                  { provider: entry.displayName },
                                ),
                            }
                          : {})}
                      />
                    )}

                    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                      {selectedComplianceBlock ? (
                        <div
                          data-model-picker-compliance-banner="true"
                          className="shrink-0 border-b border-destructive/45 bg-destructive/10 px-2.5 py-2"
                        >
                          <button
                            type="button"
                            data-pmx-agy-waiver-badge="true"
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              onRequestClose?.();
                              selectedComplianceBlock.onOpenWaiver();
                            }}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-destructive bg-background/95 px-2.5 py-1.5 text-left text-xs font-semibold text-destructive shadow-xs transition-colors hover:bg-destructive/10"
                          >
                            <span className="inline-flex min-w-0 items-center gap-1.5">
                              <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" />
                              <span className="truncate">{selectedComplianceBlock.badgeText}</span>
                            </span>
                            <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
                          </button>
                        </div>
                      ) : null}

                      <ModelPickerList
                        viewportRef={scrollViewportRef}
                        itemKeys={filteredItemKeys}
                        continuousSections={activeContinuousSections}
                        agentScoped={agentScoped}
                        fillHeight={fillDockedColumn}
                        fixedFiveRowHeight={fixedFiveRowHeight}
                        showTopScrollFade={showTopScrollFade}
                        showBottomScrollFade={showBottomScrollFade}
                        onScroll={handleViewportScroll}
                        onUserScrollIntent={handleViewportUserScrollIntent}
                        renderItem={({ item: modelKey, index }) => {
                          const legacySection = legacySectionByKey.get(modelKey);
                          if (legacySection) {
                            return (
                              <ComboboxItem
                                hideIndicator
                                index={index}
                                value={modelKey}
                                data-model-picker-item-key={modelKey}
                                aria-expanded={legacySection.isExpanded}
                                data-model-picker-more-models="true"
                                className="group h-9 min-h-9 w-full cursor-pointer"
                              >
                                <span className="text-xs font-medium leading-snug text-muted-foreground group-hover:text-foreground group-data-highlighted:text-foreground">
                                  {legacySection.isExpanded
                                    ? gt("Show fewer models")
                                    : gt("More models ({count})", {
                                        count: legacySection.legacyModels.length,
                                      })}
                                </span>
                                <ChevronRightIcon
                                  aria-hidden="true"
                                  className={cn(
                                    "ms-auto size-3.5 shrink-0 text-muted-foreground transition-transform",
                                    legacySection.isExpanded && "rotate-90",
                                  )}
                                />
                              </ComboboxItem>
                            );
                          }
                          const subProviderSection = subProviderSectionByKey.get(modelKey);
                          if (subProviderSection) {
                            const unavailable = subProviderSection.unavailableReason !== undefined;
                            return (
                              <ComboboxItem
                                hideIndicator
                                index={index}
                                value={modelKey}
                                data-model-picker-item-key={modelKey}
                                disabled={unavailable}
                                aria-expanded={
                                  unavailable ? undefined : subProviderSection.isExpanded
                                }
                                className="group w-full cursor-pointer"
                              >
                                <div className="min-w-0 flex-1 text-left">
                                  <div className="flex min-w-0 items-center gap-2">
                                    <div className="min-w-0 truncate text-sm font-normal leading-snug">
                                      {subProviderSection.name}
                                    </div>
                                    {unavailable ? (
                                      <Badge variant="outline" size="sm">
                                        {gt("Unavailable", {
                                          $context: "backend cannot be used right now",
                                        })}
                                      </Badge>
                                    ) : null}
                                  </div>
                                  <div className="mt-1 text-xs font-normal leading-snug text-muted-foreground">
                                    {subProviderSection.unavailableReason ??
                                      gt(
                                        "{count, plural, one {{count} model} other {{count} models}}",
                                        {
                                          count: subProviderSection.models.length,
                                        },
                                      )}
                                  </div>
                                </div>
                                {unavailable ? null : (
                                  <ChevronRightIcon
                                    className={cn(
                                      "size-4 shrink-0 transition-transform",
                                      subProviderSection.isExpanded && "rotate-90",
                                    )}
                                  />
                                )}
                              </ComboboxItem>
                            );
                          }
                          const model = filteredModelByKey.get(modelKey);
                          if (!model) {
                            return null;
                          }
                          const disabledReason =
                            getModelDisabledReason?.(model.instanceId, model.slug) ?? null;
                          const complianceBlock =
                            complianceBlockByInstance.get(model.instanceId) ?? null;
                          if (complianceBlock) {
                            const blockedBrandId = resolveModelRowBrandId({
                              slug: model.slug,
                              name: model.name,
                            });
                            const blockedRow = (
                              <ComboboxItem
                                key={modelKey}
                                hideIndicator
                                selectedFill={false}
                                index={index}
                                value={modelKey}
                                aria-disabled="true"
                                data-model-picker-item-key={modelKey}
                                data-model-row-blocked="true"
                                data-model-row-single-line="true"
                                data-model-row-scoped={agentScoped ? "true" : undefined}
                                onClick={(event) => {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onRequestClose?.();
                                  complianceBlock.onOpenWaiver();
                                }}
                                className="group relative h-9 min-h-9 w-full !min-w-0 max-w-full cursor-not-allowed"
                              >
                                <div className="flex min-w-0 flex-1 items-center gap-2 opacity-60">
                                  {blockedBrandId !== null ? (
                                    <AgentBrandLogo
                                      provider={blockedBrandId}
                                      size={16}
                                      className="shrink-0 grayscale"
                                      iconClassName="text-foreground"
                                    />
                                  ) : (
                                    <ProviderInstanceIcon
                                      driverKind={model.driverKind}
                                      displayName={model.instanceDisplayName}
                                      instanceId={model.instanceId}
                                      accentColor={model.instanceAccentColor}
                                      acpRegistryAgentId={model.acpRegistryAgentId}
                                      acpRegistryIconUrl={model.acpRegistryIconUrl}
                                      showBadge={badgedInstanceIds.has(model.instanceId)}
                                      className="size-4 shrink-0 grayscale"
                                      iconClassName="size-4"
                                      indicatorBackground="var(--popover)"
                                      badgeClassName="right-[-0.125rem] bottom-[-0.125rem] h-3 min-w-3 px-0.5 text-5xs"
                                    />
                                  )}
                                  <div className="min-w-0 flex-1 truncate text-left text-sm font-medium leading-snug text-muted-foreground">
                                    {getDisplayModelName(model)}
                                  </div>
                                </div>
                                <span
                                  data-pmx-agy-waiver-badge="true"
                                  className="ms-auto inline-flex shrink-0 cursor-pointer items-center rounded border border-destructive bg-background/95 px-1.5 py-0.5 text-2xs font-semibold leading-tight text-destructive shadow-xs"
                                >
                                  {complianceBlock.badgeText}
                                </span>
                              </ComboboxItem>
                            );
                            if (!complianceBlock.tooltip) {
                              return blockedRow;
                            }
                            return (
                              <Tooltip key={modelKey}>
                                <TooltipTrigger render={blockedRow} />
                                <TooltipPopup side="left" align="center">
                                  {complianceBlock.tooltip}
                                </TooltipPopup>
                              </Tooltip>
                            );
                          }
                          return (
                            <ModelListRow
                              key={modelKey}
                              index={index}
                              slug={model.slug}
                              name={model.name}
                              subProvider={model.subProvider}
                              instanceId={model.instanceId}
                              driverKind={model.driverKind}
                              providerDisplayName={model.instanceDisplayName}
                              providerAccentColor={model.instanceAccentColor}
                              acpRegistryAgentId={model.acpRegistryAgentId}
                              acpRegistryIconUrl={model.acpRegistryIconUrl}
                              isFavorite={favoritesSet.has(
                                providerModelKey(model.instanceId, model.slug),
                              )}
                              isSelected={
                                selectedModelKeys !== undefined
                                  ? selectedModelKeySet.has(modelKey)
                                  : modelKey === activeModelKey
                              }
                              favoriteStarOnHover={
                                effectiveSelectedInstanceId === "favorites" && !isSearching
                              }
                              showInstanceBadge={badgedInstanceIds.has(model.instanceId)}
                              showNewBadge={model.badge === "new"}
                              unavailable={model.isUnavailable === true}
                              disabledReason={disabledReason}
                              agentScoped={agentScoped}
                              onToggleFavorite={toggleFavorite}
                            />
                          );
                        }}
                      />
                      <ModelPickerProviderNotices
                        setupEntries={providerSetupEntries}
                        updateRequiredNotices={updateRequiredNotices}
                        emptyLabel={
                          effectiveSelectedInstanceId === "favorites" && !isSearching
                            ? gt("No favorites yet")
                            : workspaceModelsScanning
                              ? gt("Searching project models...")
                              : gt("No models found")
                        }
                        onRequestClose={onRequestClose}
                        onOpenProviderSetup={onOpenProviderSetup}
                      />
                      {props.listFooter}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </Combobox>
      </div>
    </TooltipProvider>
  );
});
