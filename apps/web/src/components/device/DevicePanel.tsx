import { DeviceHostUpdates } from "./DeviceHostUpdates";
import type {
  DeviceImageVariant,
  DevicePlatform,
  DeviceServiceState,
  DeviceSummary,
  ScopedThreadRef,
} from "@prismux/core-contracts";
import {
  ArrowUpRight,
  Bot,
  Check,
  CircleAlert,
  Clock,
  Copy,
  Download,
  Globe,
  MoreVertical,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Store,
  Trash2,
  X,
} from "lucide-react";
import { useAtomMount } from "@effect/atom-react";
import { T, useGT, Var } from "gt-react";
import { type ReactNode, useState, useSyncExternalStore } from "react";

import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";
import { usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
  type RightPanelSurface,
} from "~/rightPanelStore";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";
import { focusPanelTerminalAfterClose } from "~/lib/terminalFocus";
import {
  deviceEnvironment,
  deviceHostProbeAtom,
  NO_DEVICE_PROBE_ATOM,
  useDeviceState,
} from "~/state/device";
import { useServerConfigs } from "~/state/entities";
import { formatEnvironmentQueryError } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { DeviceBootstrapPanel } from "./DeviceBootstrapPanel";
import { DeviceLoadingView } from "./DeviceLoadingView";
import {
  deviceHubReadiness,
  incompleteListings,
  isAndroidDiscoveryUncertain,
  mapAppLocaleToDeviceBcp47,
} from "./DeviceSetup";
import { DeviceWorkspace } from "./DeviceWorkspace";
import { PreviewPanelShell, type PreviewPanelMode } from "../preview/PreviewPanelShell";

const deviceKey = (device: Pick<DeviceSummary, "hostId" | "id">) =>
  `${device.hostId}\u0000${device.id}`;

function resolveActiveVariant(
  state: DeviceServiceState,
  featuredDevice: DeviceSummary | null,
): DeviceImageVariant | null {
  if (featuredDevice?.platform === "android" && !featuredDevice.physical) {
    return featuredDevice.hasPlayStore ? "playstore" : "root";
  }
  if (state.bootstrap?.activeImageVariant) return state.bootstrap.activeImageVariant;
  const localAndroid = state.devices.find(
    (device) =>
      device.hostId === "local" &&
      device.platform === "android" &&
      !device.physical &&
      device.isDefault,
  );
  if (localAndroid) return localAndroid.hasPlayStore ? "playstore" : "root";
  return null;
}

export function DevicePanel(props: {
  readonly mode: PreviewPanelMode;
  readonly threadRef: ScopedThreadRef;
  readonly surface: Extract<RightPanelSurface, { kind: "device" }>;
  readonly visible: boolean;
  readonly onDismissSetup: () => void;
}) {
  const { environmentId, threadId } = props.threadRef;
  const gt = useGT();
  const i18nSnapshot = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  const preferredLocale = mapAppLocaleToDeviceBcp47(i18nSnapshot.locale);
  const { state, loaded, error: stateError, refresh: refreshState } = useDeviceState(environmentId);
  const serverConfig = useServerConfigs().get(environmentId);
  const idleShutdownMinutes = serverConfig?.settings.deviceIdleShutdownMinutes ?? 15;
  const list = useAtomCommand(deviceEnvironment.list, { reportFailure: false });
  const open = useAtomCommand(deviceEnvironment.open);
  const close = useAtomCommand(deviceEnvironment.close);
  const shutdown = useAtomCommand(deviceEnvironment.shutdown);
  const manage = useAtomCommand(deviceEnvironment.manage, { reportFailure: false });
  const [refreshingList, setRefreshingList] = useState(false);
  const [stoppingDeviceKey, setStoppingDeviceKey] = useState<string | null>(null);
  const [managingDeviceKey, setManagingDeviceKey] = useState<string | null>(null);
  const [selectedDeviceKey, setSelectedDeviceKey] = useState<string | null>(null);
  const [showCreateAvd, setShowCreateAvd] = useState(false);
  const [newAvdName, setNewAvdName] = useState("");
  const [newAvdVariant, setNewAvdVariant] = useState<DeviceImageVariant>("root");
  const [renamingDevice, setRenamingDevice] = useState<{
    readonly avdName: string;
    readonly value: string;
  } | null>(null);
  const [confirmDeleteDefault, setConfirmDeleteDefault] = useState<string | null>(null);

  const localizeHostLabel = (hostId: string): string => {
    const host = state.hosts.find((candidate) => candidate.id === hostId);
    if (!host) return gt("Device host");
    return host.kind === "local" ? gt("This machine") : host.label;
  };

  // The panel stays mounted across thread switches, so an in-flight open or
  // power-off is tagged with the thread it belongs to and only shown there.
  const scope = `${environmentId}\u0000${threadId}`;
  const [operation, setOperation] = useState<{
    readonly scope: string;
    readonly pending: DeviceSummary | null;
    readonly error: string | null;
  } | null>(null);
  const pendingDevice = operation?.scope === scope ? operation.pending : null;
  const operationError = operation?.scope === scope ? operation.error : null;
  const pendingDeviceKey = pendingDevice ? deviceKey(pendingDevice) : null;

  const hostDisabled = state.hostStatus === "disabled";

  useAtomMount(
    props.visible && loaded && !hostDisabled
      ? deviceHostProbeAtom(environmentId)
      : NO_DEVICE_PROBE_ATOM,
  );

  const sessions = state.sessions.filter((session) => session.threadId === threadId);
  const activeSession = props.surface.target
    ? sessions.find(
        (session) =>
          session.deviceId === props.surface.target?.deviceId &&
          session.hostId === props.surface.target.hostId,
      )
    : undefined;
  const activeSessionActivity = activeSession
    ? (state.sessionActivities ?? []).find(
        (entry) =>
          entry.threadId === activeSession.threadId &&
          entry.hostId === activeSession.hostId &&
          entry.deviceId === activeSession.deviceId,
      )
    : undefined;
  const activeControlState = activeSession
    ? (state.controlStates ?? []).find(
        (entry) =>
          entry.hostId === activeSession.hostId && entry.deviceId === activeSession.deviceId,
      )
    : undefined;
  const activeDevice = activeSession
    ? state.devices.find(
        (device) => device.hostId === activeSession.hostId && device.id === activeSession.deviceId,
      )
    : undefined;
  const activeHost = activeDevice
    ? state.hosts.find((host) => host.id === activeDevice.hostId)
    : undefined;

  const grouped = groupDevices(state);
  const orderedDevices = grouped.flatMap((group) => group.devices);
  const featuredDevice =
    (selectedDeviceKey
      ? orderedDevices.find((device) => deviceKey(device) === selectedDeviceKey)
      : undefined) ??
    orderedDevices[0] ??
    null;
  const activeVariant = resolveActiveVariant(state, featuredDevice);

  const startOperation = (pending: DeviceSummary | null) => {
    const started = { scope, pending, error: null };
    setOperation(started);
    // Returning to the same thread can start a newer operation before this one settles.
    return (error: string | null) =>
      setOperation((current) =>
        current === started ? { ...started, pending: null, error } : current,
      );
  };

  const selectDevice = async (value: string) => {
    const device = state.devices.find((candidate) => deviceKey(candidate) === value);
    if (!device) return;
    const settleOperation = startOperation(device);
    const result = await open({
      environmentId,
      input: {
        threadId,
        hostId: device.hostId,
        deviceId: device.id,
        platform: device.platform,
        preferredLocale,
      },
    });
    if (result._tag === "Failure") settleOperation(formatEnvironmentQueryError(result.cause));
    else {
      // The server opened the device for the starting thread, so its tab opens there.
      useRightPanelStore.getState().openDevice(props.threadRef, {
        hostId: result.value.hostId,
        deviceId: result.value.deviceId,
        platform: device.platform,
        name: device.name,
      });
      settleOperation(null);
    }
  };

  const floatActive = () => {
    if (!activeDevice) return;
    usePreviewMiniPlayerStore.getState().open(props.threadRef, {
      kind: "device",
      hostId: activeDevice.hostId,
      deviceId: activeDevice.id,
      platform: activeDevice.platform,
      name: activeDevice.name,
    });
    useRightPanelStore.getState().close(props.threadRef);
  };

  const closeSurface = () => {
    const store = useRightPanelStore.getState();
    const { activeSurfaceId } = selectThreadRightPanelState(store.byThreadKey, props.threadRef);
    store.closeSurface(props.threadRef, props.surface.id);
    focusPanelTerminalAfterClose(props.threadRef, activeSurfaceId);
  };

  const closeActive = (powerOff: boolean) => {
    if (!powerOff) {
      closeSurface();
      return;
    }
    if (!activeSession) return;
    const settleOperation = startOperation(null);
    void close({
      environmentId,
      input: {
        threadId,
        hostId: activeSession.hostId,
        deviceId: activeSession.deviceId,
        shutdown: powerOff,
      },
    }).then((result) => {
      if (result._tag === "Failure") settleOperation(formatEnvironmentQueryError(result.cause));
      else closeSurface();
    });
  };

  const stopDeviceFromPicker = async (device: DeviceSummary) => {
    const key = deviceKey(device);
    if (stoppingDeviceKey !== null || pendingDeviceKey !== null) return;
    setStoppingDeviceKey(key);
    const settleOperation = startOperation(null);
    const result = await shutdown({
      environmentId,
      input: {
        hostId: device.hostId,
        deviceId: device.id,
        platform: device.platform,
      },
    });
    if (result._tag === "Failure") {
      settleOperation(formatEnvironmentQueryError(result.cause));
    } else {
      settleOperation(null);
    }
    setStoppingDeviceKey(null);
  };

  const refreshDevices = () => {
    if (refreshingList) return;
    setRefreshingList(true);
    void list({ environmentId, input: {} }).finally(() => setRefreshingList(false));
  };

  const runManageAction = (
    key: string,
    input: Parameters<typeof manage>[0]["input"],
    onSuccess?: () => void,
  ) => {
    if (managingDeviceKey !== null) return;
    setManagingDeviceKey(key);
    const settleOperation = startOperation(null);
    void manage({ environmentId, input })
      .then((result) => {
        if (result._tag === "Failure") {
          settleOperation(formatEnvironmentQueryError(result.cause));
        } else if (!result.value.ok) {
          settleOperation(result.value.summary);
        } else {
          settleOperation(null);
          onSuccess?.();
        }
      })
      .finally(() => {
        setManagingDeviceKey(null);
      });
  };

  const bootingDevices =
    state.bootingDevices?.filter((device) => device.threadId === threadId) ?? [];
  const activeBooting = bootingDevices[0] ?? null;
  const bootingSummary = activeBooting
    ? state.devices.find(
        (candidate) =>
          candidate.hostId === activeBooting.hostId &&
          (candidate.id === activeBooting.id || candidate.name === activeBooting.name),
      )
    : undefined;
  const loadingTarget = pendingDevice ?? bootingSummary ?? null;
  const { ready: hostReady, busy: hostBusy } = deviceHubReadiness(state);
  const loading =
    !activeDevice && (pendingDevice !== null || activeBooting !== null || hostBusy || !loaded);
  // Without a first snapshot a failed subscription never settles on its own.
  const loadError = loaded ? null : stateError;
  const diagnostics = state.hosts.flatMap((host) => {
    const status = state.hostStatuses[host.id];
    const detail = status?.detail ?? (host.kind === "local" ? state.hostStatusDetail : undefined);
    return detail && (status?.status ?? state.hostStatus) === "ready"
      ? [
          {
            hostId: host.id,
            label: host.label,
            detail,
            incompletePlatforms: incompleteListings(status),
          },
        ]
      : [];
  });
  const unavailablePlatforms = state.hosts.flatMap((host) =>
    host.platforms
      .filter((platform) => !platform.available)
      .map((platform) => ({ ...platform, hostId: host.id, hostLabel: host.label })),
  );

  const renderEditionBadge = (device: DeviceSummary | null) => {
    if (!device || device.platform !== "android" || device.physical) return null;
    if (device.hasPlayStore) {
      return (
        <Badge size="sm" variant="secondary">
          <Store className="size-2.5" />
          <span>{gt("Google Play edition")}</span>
        </Badge>
      );
    }
    return (
      <Badge size="sm" variant="secondary">
        <ShieldCheck className="size-2.5" />
        <span>{gt("Root dev edition")}</span>
      </Badge>
    );
  };

  const renderManageMenu = (device: DeviceSummary, key: string) => {
    if (device.hostId !== "local" || device.platform !== "android" || device.physical) {
      return null;
    }
    return (
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              disabled={managingDeviceKey !== null}
              aria-label={gt("Manage {name}", { name: device.name })}
            />
          }
        >
          {managingDeviceKey === key ? (
            <Spinner size="xs" />
          ) : (
            <MoreVertical className="size-3.5" />
          )}
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem
            onClick={() => {
              const source = device.avdName ?? device.name;
              const suffix = String(Date.now()).slice(-4);
              runManageAction(key, {
                action: "clone",
                sourceName: source,
                newName: `${source}_${suffix}`,
              });
            }}
          >
            <Copy className="size-3.5" />
            <T>Clone emulator</T>
          </MenuItem>
          {!device.booted ? (
            <MenuItem
              onClick={() => {
                const avd = device.avdName ?? device.name;
                setSelectedDeviceKey(key);
                setRenamingDevice({ avdName: avd, value: avd });
              }}
            >
              <Pencil className="size-3.5" />
              <T>Rename emulator</T>
            </MenuItem>
          ) : null}
          <MenuItem
            onClick={() =>
              runManageAction(key, {
                action: "upgrade_image",
                imageVariant: device.hasPlayStore ? "playstore" : "root",
              })
            }
          >
            <Download className="size-3.5" />
            <T>Upgrade system image</T>
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            variant="destructive"
            onClick={() => {
              const avd = device.avdName ?? device.name;
              setSelectedDeviceKey(key);
              if (device.isDefault) {
                setConfirmDeleteDefault(avd);
                return;
              }
              runManageAction(key, {
                action: "delete",
                name: avd,
              });
            }}
          >
            <Trash2 className="size-3.5" />
            <T>Delete emulator</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
    );
  };

  if (loaded && (!state.onboardingCompleted || hostDisabled)) {
    return (
      <PreviewPanelShell mode={props.mode}>
        <div className="scrollbar-gutter-both flex size-full flex-col overflow-y-auto px-5 py-6">
          <div className="my-auto w-full">
            <DeviceBootstrapPanel environmentId={environmentId} state={state} />
          </div>
        </div>
      </PreviewPanelShell>
    );
  }

  return (
    <PreviewPanelShell mode={props.mode}>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          className={cn(
            "shrink-0 bg-background/85 backdrop-blur-sm [[data-pmx-glass='1']_&]:bg-transparent",
            loading && "absolute inset-x-0 top-0 z-10 max-h-[40%] overflow-y-auto",
          )}
        >
          <div hidden={!!activeDevice}>
            {diagnostics.map((diagnostic) => (
              <DeviceDiscoveryWarning
                key={`${environmentId}\u0000${diagnostic.hostId}`}
                label={diagnostic.label}
                detail={diagnostic.detail}
                incompletePlatforms={diagnostic.incompletePlatforms}
                onRetry={() => list({ environmentId, input: {} })}
              />
            ))}
          </div>
          <DeviceHostUpdates state={state} environmentId={environmentId} />
          {activeDevice && bootingDevices.length > 0 ? (
            <div role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">
              <T>
                Starting <Var>{bootingDevices.map((device) => device.name).join(", ")}</Var>… This
                can take a minute.
              </T>
            </div>
          ) : null}
          {operationError ? (
            <DeviceNotice onDismiss={() => setOperation(null)}>{operationError}</DeviceNotice>
          ) : null}
        </div>
        <div className="@container relative flex min-h-0 flex-1">
          {activeDevice && activeSession ? (
            <DeviceWorkspace
              key={`${environmentId}\u0000${deviceKey(activeDevice)}`}
              environmentId={environmentId}
              threadId={threadId}
              device={activeDevice}
              hostLabel={localizeHostLabel(activeDevice.hostId)}
              hostKind={activeHost?.kind}
              hostDiagnostics={
                diagnostics.find(({ hostId }) => hostId === activeDevice.hostId)?.detail
              }
              controlState={activeControlState}
              sessionActivity={activeSessionActivity}
              visible={props.visible}
              onFloat={floatActive}
              onClose={() => closeActive(false)}
              onPowerOff={() => closeActive(true)}
            />
          ) : loading ? (
            <DeviceLoadingView
              name={loadingTarget?.name ?? activeBooting?.name ?? gt("Devices")}
              description={
                loadingTarget
                  ? `${localizeHostLabel(loadingTarget.hostId)} · ${loadingTarget.version}`
                  : activeBooting
                    ? localizeHostLabel(activeBooting.hostId)
                    : ""
              }
              badge={renderEditionBadge(loadingTarget)}
              stage="opening"
              message={
                loadError ??
                (pendingDevice
                  ? pendingDevice.booted
                    ? gt("Opening device…")
                    : gt("Starting device…")
                  : activeBooting
                    ? gt("Starting emulator and waiting for system boot…")
                    : state.hostStatus === "installing"
                      ? (state.hostStatusDetail ?? gt("Installing device support…"))
                      : gt("Finding devices…"))
              }
              error={loadError !== null}
            >
              {loadError !== null ? (
                <Button size="sm" variant="outline" onClick={refreshState}>
                  <T>Retry</T>
                </Button>
              ) : null}
            </DeviceLoadingView>
          ) : (
            <div className="scrollbar-gutter-both flex size-full flex-col overflow-y-auto px-4 py-4 text-sm text-muted-foreground">
              <div
                className={cn(
                  "mx-auto flex min-h-full w-full max-w-lg flex-col gap-3.5",
                  grouped.length === 0 && "justify-center text-center",
                )}
              >
                {grouped.length === 0 ? (
                  <div className="w-full space-y-4">
                    <DeviceBootstrapPanel environmentId={environmentId} state={state} />
                    {state.hostStatus === "failed" && state.hostStatusDetail ? (
                      <p
                        className="mx-auto max-h-32 w-full max-w-xl overflow-y-auto whitespace-pre-line break-words text-left text-xs text-destructive"
                        tabIndex={0}
                      >
                        {state.hostStatusDetail}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {hostReady && featuredDevice ? (
                  <div
                    className="flex min-h-full flex-1 flex-col gap-3.5 text-left"
                    data-device-picker-shell="1"
                  >
                    {/* Compact operational header: active edition pill + create/refresh actions (no settings drawer) */}
                    <div className="pmx-artifact-card flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-primary/25 bg-primary/12 text-primary">
                          <Smartphone className="size-4" />
                        </span>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-semibold text-foreground">
                              {gt("Mobile Emulator")}
                            </span>
                            {activeVariant ? (
                              <Badge size="sm" variant="secondary">
                                {activeVariant === "playstore" ? (
                                  <Store className="size-2.5" />
                                ) : (
                                  <ShieldCheck className="size-2.5" />
                                )}
                                <span>
                                  {activeVariant === "playstore"
                                    ? gt("Google Play edition")
                                    : gt("Root dev edition")}
                                </span>
                              </Badge>
                            ) : null}
                          </div>
                          <span className="inline-flex items-center gap-1.5 truncate text-2xs text-secondary-label">
                            <Bot className="size-3 shrink-0" />
                            <span>
                              {state.agentAccessEnabled
                                ? gt("AI auto-launch & debugging ready")
                                : gt("AI device access disabled")}
                            </span>
                          </span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                variant={showCreateAvd ? "secondary" : "ghost"}
                                size="icon-xs"
                                aria-label={gt("Create emulator")}
                                onClick={() => setShowCreateAvd((open) => !open)}
                              />
                            }
                          >
                            <Plus className="size-3.5" />
                          </TooltipTrigger>
                          <TooltipPopup>{gt("Create emulator")}</TooltipPopup>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label={gt("Refresh devices")}
                                disabled={refreshingList}
                                onClick={refreshDevices}
                              />
                            }
                          >
                            <RefreshCw
                              className={cn("size-3.5", refreshingList && "animate-spin")}
                            />
                          </TooltipTrigger>
                          <TooltipPopup>{gt("Refresh devices")}</TooltipPopup>
                        </Tooltip>
                      </div>
                    </div>

                    {/* Inline create AVD card with prominent edition cards */}
                    {showCreateAvd ? (
                      <form
                        data-device-create-avd-form="1"
                        className="pmx-artifact-card flex flex-col gap-3 rounded-2xl p-3.5"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const trimmed = newAvdName.trim();
                          if (!trimmed) return;
                          runManageAction(
                            "create",
                            {
                              action: "create",
                              name: trimmed,
                              imageVariant: newAvdVariant,
                            },
                            () => {
                              setNewAvdName("");
                              setShowCreateAvd(false);
                            },
                          );
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-foreground">
                            {gt("Create Android emulator")}
                          </span>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt("Close")}
                            onClick={() => setShowCreateAvd(false)}
                          >
                            <X className="size-3.5" />
                          </Button>
                        </div>
                        <Input
                          size="compact"
                          font="mono"
                          placeholder={gt("AVD name (e.g. prismux_playstore)")}
                          value={newAvdName}
                          disabled={managingDeviceKey !== null}
                          onChange={(event) => setNewAvdName(event.target.value)}
                        />
                        <div className="grid grid-cols-2 gap-2">
                          {(
                            [
                              {
                                id: "root" as const,
                                label: gt("Root dev edition"),
                                tag: "google_apis",
                                Icon: ShieldCheck,
                              },
                              {
                                id: "playstore" as const,
                                label: gt("Google Play edition"),
                                tag: "google_apis_playstore",
                                Icon: Store,
                              },
                            ] as const
                          ).map(({ id, label, tag, Icon }) => {
                            const selected = newAvdVariant === id;
                            return (
                              <button
                                key={id}
                                type="button"
                                aria-pressed={selected}
                                onClick={() => setNewAvdVariant(id)}
                                className={cn(
                                  "flex cursor-pointer items-center gap-2 rounded-xl border p-2.5 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                                  selected
                                    ? "border-primary/75 bg-primary/10 ring-1 ring-primary/25"
                                    : "border-border/65 bg-background/40 hover:border-border hover:bg-muted/35",
                                )}
                              >
                                <span
                                  className={cn(
                                    "grid size-6 shrink-0 place-items-center rounded-lg border",
                                    selected
                                      ? "border-primary/40 bg-primary/15 text-primary"
                                      : "border-border/60 bg-muted/50 text-muted-foreground",
                                  )}
                                >
                                  <Icon className="size-3.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-xs font-medium text-foreground">
                                    {label}
                                  </span>
                                  <span className="block truncate font-mono text-3xs text-muted-foreground">
                                    {tag}
                                  </span>
                                </span>
                                <span
                                  aria-hidden
                                  className={cn(
                                    "grid size-4 shrink-0 place-items-center rounded-full border",
                                    selected
                                      ? "border-primary bg-primary text-primary-foreground"
                                      : "border-border/75 text-transparent",
                                  )}
                                >
                                  <Check className="size-2.5" strokeWidth={2.5} />
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex justify-end gap-1.5">
                          <Button
                            type="submit"
                            size="xs"
                            disabled={managingDeviceKey !== null || !newAvdName.trim()}
                          >
                            {managingDeviceKey === "create" ? <Spinner size="xs" /> : null}
                            <span>{gt("Create")}</span>
                          </Button>
                        </div>
                      </form>
                    ) : null}

                    {/* Operational featured device stage — fills idle viewport gracefully */}
                    {(() => {
                      const key = deviceKey(featuredDevice);
                      const isStarting = pendingDeviceKey === key;
                      const isStopping = stoppingDeviceKey === key;
                      const hostText = localizeHostLabel(featuredDevice.hostId);
                      const stateText = featuredDevice.booted
                        ? gt("Running", { $context: "device state" })
                        : gt("Stopped", { $context: "device state" });
                      return (
                        <div
                          data-device-stage={featuredDevice.id}
                          className="pmx-artifact-card my-auto flex flex-col gap-4 overflow-hidden rounded-2xl p-4 sm:p-5"
                        >
                          {/* Stage top meta strip */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                aria-hidden
                                className={cn(
                                  "size-2 shrink-0 rounded-full",
                                  featuredDevice.booted
                                    ? "bg-success ring-2 ring-success/30"
                                    : "bg-muted-foreground/50",
                                )}
                              />
                              <span className="truncate text-xs font-medium text-secondary-label">
                                {`${featuredDevice.platform === "ios" ? "iOS" : "Android"} · ${hostText} · ${stateText}`}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {featuredDevice.isDefault ? (
                                <Badge size="sm" variant="secondary">
                                  {gt("Global default")}
                                </Badge>
                              ) : null}
                              {renderManageMenu(featuredDevice, key)}
                            </div>
                          </div>

                          {/* Stylized virtual phone silhouette */}
                          <div className="relative mx-auto flex w-full max-w-56 flex-col items-center rounded-3xl border border-border/75 bg-gradient-to-b from-muted/55 via-background/75 to-muted/40 px-4 pt-3 pb-5 shadow-inner [[data-pmx-glass='1']_&]:border-white/18 [[data-pmx-glass='1']_&]:from-white/10 [[data-pmx-glass='1']_&]:via-card/30 [[data-pmx-glass='1']_&]:to-white/5">
                            {/* Top speaker / camera notch */}
                            <div
                              aria-hidden
                              className="mb-4 flex items-center gap-1.5 rounded-full border border-border/50 bg-background/70 px-3 py-1 [[data-pmx-glass='1']_&]:border-white/15 [[data-pmx-glass='1']_&]:bg-black/25"
                            >
                              <span className="h-1 w-8 rounded-full bg-muted-foreground/35" />
                              <span className="size-1.5 rounded-full bg-muted-foreground/45" />
                            </div>

                            <div
                              className={cn(
                                "relative grid size-14 place-items-center rounded-2xl border transition-colors",
                                featuredDevice.booted
                                  ? "border-success/40 bg-success/12 text-success"
                                  : "border-primary/30 bg-primary/10 text-primary",
                              )}
                            >
                              <Smartphone className="size-7" />
                              <span
                                aria-hidden
                                className={cn(
                                  "absolute -right-1 -bottom-1 size-3 rounded-full border-2 border-card",
                                  featuredDevice.booted
                                    ? "bg-success motion-safe:animate-pulse"
                                    : "bg-muted-foreground/50",
                                )}
                              />
                            </div>

                            <div className="mt-3 flex w-full flex-col items-center gap-1 text-center">
                              <span className="max-w-full truncate text-sm font-semibold text-foreground">
                                {featuredDevice.name}
                              </span>
                              <span className="text-2xs text-secondary-label">
                                {featuredDevice.version}
                              </span>
                            </div>

                            <div className="mt-2.5 flex flex-wrap items-center justify-center gap-1.5">
                              {renderEditionBadge(featuredDevice)}
                              {(featuredDevice.leaseCount ?? 0) > 1 ? (
                                <Badge size="sm" variant="outline">
                                  {gt("{count} threads", { count: featuredDevice.leaseCount })}
                                </Badge>
                              ) : null}
                            </div>

                            {/* Bottom home gesture indicator */}
                            <div
                              aria-hidden
                              className="mt-5 h-1 w-16 rounded-full bg-muted-foreground/25"
                            />
                          </div>

                          {/* Inline rename / confirm delete prompts when triggered from menu */}
                          {renamingDevice &&
                          renamingDevice.avdName ===
                            (featuredDevice.avdName ?? featuredDevice.name) ? (
                            <form
                              className="flex items-center gap-1.5"
                              onSubmit={(event) => {
                                event.preventDefault();
                                const nextName = renamingDevice.value.trim();
                                if (!nextName || nextName === renamingDevice.avdName) {
                                  setRenamingDevice(null);
                                  return;
                                }
                                runManageAction(
                                  key,
                                  {
                                    action: "rename",
                                    name: renamingDevice.avdName,
                                    newName: nextName,
                                  },
                                  () => setRenamingDevice(null),
                                );
                              }}
                            >
                              <Input
                                size="compact"
                                font="mono"
                                value={renamingDevice.value}
                                onChange={(event) =>
                                  setRenamingDevice({
                                    avdName: renamingDevice.avdName,
                                    value: event.target.value,
                                  })
                                }
                              />
                              <Button type="submit" size="xs" variant="outline">
                                {gt("Save")}
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                onClick={() => setRenamingDevice(null)}
                              >
                                {gt("Cancel")}
                              </Button>
                            </form>
                          ) : null}

                          {confirmDeleteDefault ===
                          (featuredDevice.avdName ?? featuredDevice.name) ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                              <span>{gt("Delete default emulator?")}</span>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  size="xs"
                                  variant="destructive"
                                  onClick={() =>
                                    runManageAction(
                                      key,
                                      {
                                        action: "delete",
                                        name: featuredDevice.avdName ?? featuredDevice.name,
                                        confirmDefaultDelete: true,
                                      },
                                      () => setConfirmDeleteDefault(null),
                                    )
                                  }
                                >
                                  {gt("Confirm")}
                                </Button>
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  onClick={() => setConfirmDeleteDefault(null)}
                                >
                                  {gt("Cancel")}
                                </Button>
                              </div>
                            </div>
                          ) : null}

                          {/* Compact capability telemetry chips */}
                          <div className="grid grid-cols-2 gap-2">
                            <div className="rounded-xl border border-border/55 bg-background/45 px-3 py-2 [[data-pmx-glass='1']_&]:border-white/12 [[data-pmx-glass='1']_&]:bg-card/25">
                              <div className="text-3xs text-muted-foreground">
                                {gt("Image capabilities")}
                              </div>
                              <div className="mt-0.5 truncate text-xs font-medium text-foreground">
                                {featuredDevice.platform === "ios"
                                  ? gt("iOS Simulator")
                                  : featuredDevice.hasPlayStore
                                    ? gt("Google Play Store")
                                    : gt("Root & full AI debug")}
                              </div>
                            </div>
                            <div className="rounded-xl border border-border/55 bg-background/45 px-3 py-2 [[data-pmx-glass='1']_&]:border-white/12 [[data-pmx-glass='1']_&]:bg-card/25">
                              <div className="text-3xs text-muted-foreground">
                                {gt("Language sync")}
                              </div>
                              <div className="mt-0.5 flex items-center gap-1 truncate text-xs font-medium text-foreground">
                                <Globe className="size-3 shrink-0 text-primary" />
                                <span className="truncate font-mono">{preferredLocale}</span>
                              </div>
                            </div>
                          </div>

                          {/* Primary launch & power controls */}
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={pendingDeviceKey !== null || isStopping}
                              aria-label={
                                featuredDevice.booted
                                  ? gt("Open {name}", { name: featuredDevice.name })
                                  : gt("Start {name}", { name: featuredDevice.name })
                              }
                              onClick={() => void selectDevice(key)}
                              className="pmx-plan-cta-pill inline-flex h-9 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-55"
                            >
                              {isStarting ? (
                                <Spinner size="xs" />
                              ) : featuredDevice.booted ? (
                                <ArrowUpRight className="size-4" />
                              ) : (
                                <Play className="size-3.5" />
                              )}
                              <span>
                                {featuredDevice.booted ? gt("Open screen") : gt("Launch emulator")}
                              </span>
                            </button>
                            {featuredDevice.booted && !featuredDevice.physical ? (
                              <Tooltip>
                                <TooltipTrigger
                                  render={
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      disabled={isStopping || pendingDeviceKey !== null}
                                      aria-label={gt("Power off {name}", {
                                        name: featuredDevice.name,
                                      })}
                                      onClick={() => void stopDeviceFromPicker(featuredDevice)}
                                    />
                                  }
                                >
                                  {isStopping ? (
                                    <Spinner size="xs" />
                                  ) : (
                                    <Power className="size-3.5 text-destructive" />
                                  )}
                                  <span>{gt("Power off")}</span>
                                </TooltipTrigger>
                                <TooltipPopup>{gt("Power off device")}</TooltipPopup>
                              </Tooltip>
                            ) : null}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Multi-device switcher strip when more than one device exists */}
                    {orderedDevices.length > 1 ? (
                      <section className="space-y-2" data-device-switcher="1">
                        <div className="flex items-center justify-between px-1">
                          <h3 className="text-2xs font-medium tracking-wide text-secondary-label uppercase">
                            {gt("Available devices")}
                          </h3>
                          <span className="text-2xs text-muted-foreground tabular-nums">
                            {orderedDevices.length}
                          </span>
                        </div>
                        <div className="flex flex-col gap-1.5">
                          {orderedDevices.map((device) => {
                            const key = deviceKey(device);
                            const isSelected = key === deviceKey(featuredDevice);
                            return (
                              <button
                                key={key}
                                type="button"
                                data-device-card={device.id}
                                aria-pressed={isSelected}
                                onClick={() => setSelectedDeviceKey(key)}
                                className={cn(
                                  "flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                                  isSelected
                                    ? "border-primary/70 bg-primary/10 ring-1 ring-primary/25"
                                    : "border-border/60 bg-card/45 hover:border-border hover:bg-muted/35 [[data-pmx-glass='1']_&]:border-white/12 [[data-pmx-glass='1']_&]:bg-card/25",
                                )}
                              >
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <span
                                    aria-hidden
                                    className={cn(
                                      "size-2 shrink-0 rounded-full",
                                      device.booted ? "bg-success" : "bg-muted-foreground/45",
                                    )}
                                  />
                                  <div className="min-w-0">
                                    <div className="truncate text-xs font-medium text-foreground">
                                      {device.name}
                                    </div>
                                    <div className="truncate text-2xs text-secondary-label">
                                      {`${localizeHostLabel(device.hostId)} · ${device.version}`}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {device.platform === "android" && !device.physical ? (
                                    <Badge size="sm" variant="outline">
                                      {device.hasPlayStore ? gt("Play Store") : gt("Root")}
                                    </Badge>
                                  ) : null}
                                  {isSelected ? (
                                    <Badge size="sm" variant="secondary">
                                      {gt("Selected")}
                                    </Badge>
                                  ) : null}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    ) : null}

                    {/* Footer status strip */}
                    <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/40 px-1 pt-2.5 text-2xs text-muted-foreground">
                      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                        <Clock className="size-3 shrink-0 opacity-75" />
                        <span className="truncate">
                          {idleShutdownMinutes > 0
                            ? gt("Auto-shuts down idle emulators after {minutes} min", {
                                minutes: idleShutdownMinutes,
                              })
                            : gt("Idle emulator auto-shutdown is off")}
                        </span>
                      </span>
                    </div>
                  </div>
                ) : null}

                {hostReady &&
                !isAndroidDiscoveryUncertain(state) &&
                !state.devices.some((device) => device.platform === "android") &&
                !unavailablePlatforms.some((platform) => platform.platform === "android") ? (
                  <p className="max-w-sm text-xs">
                    <T>
                      No Android virtual devices found. Create one in Android Studio's Device
                      Manager, then refresh.
                    </T>
                  </p>
                ) : null}
                {loaded && !hostBusy && grouped.length === 0 ? (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button variant="outline" size="sm" onClick={refreshDevices}>
                      <T>Refresh devices</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </PreviewPanelShell>
  );
}

function DeviceNotice(props: { readonly onDismiss: () => void; readonly children: ReactNode }) {
  const gt = useGT();
  return (
    <div
      role="alert"
      className="flex items-start gap-2 border-b bg-destructive/5 px-3 py-2 text-xs text-destructive"
    >
      <CircleAlert className="mt-1 size-3.5 shrink-0" />
      <div
        className="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words"
        tabIndex={0}
      >
        {props.children}
      </div>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt("Dismiss device error")}
        onClick={props.onDismiss}
      >
        <X />
      </Button>
    </div>
  );
}

function DeviceDiscoveryWarning(props: {
  readonly label: string;
  readonly detail: string;
  readonly incompletePlatforms: readonly DevicePlatform[];
  readonly onRetry: () => Promise<unknown>;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [dismissedCause, setDismissedCause] = useState<string | null>(null);
  const cause = `${props.incompletePlatforms.join()}\u0000${props.detail}`;
  // A dismissal hides one occurrence; a cause that returns later shows again.
  if (dismissedCause !== null && dismissedCause !== cause) setDismissedCause(null);
  if (dismissedCause === cause) return null;
  const platforms = props.incompletePlatforms.map((platform) =>
    platform === "ios" ? "iOS" : "Android",
  );
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b px-3 py-1 text-xs text-muted-foreground"
    >
      <span className="flex min-w-0 flex-1 basis-56 items-start gap-2">
        <CircleAlert className="mt-px size-3.5 shrink-0 text-warning-foreground" />
        <span className="min-w-0">
          {platforms.length > 1
            ? gt("{first} and {second} lists on {host} may be incomplete.", {
                first: platforms[0],
                second: platforms[1],
                host: props.label,
              })
            : platforms.length === 1
              ? gt("{platform} list on {host} may be incomplete.", {
                  platform: platforms[0],
                  host: props.label,
                })
              : gt("Device discovery on {host} reported a warning.", { host: props.label })}
        </span>
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-0.5">
        {platforms.length > 0 ? (
          <Button
            size="micro"
            variant="ghost"
            disabled={retrying}
            aria-label={gt("Retry device discovery on {host}", { host: props.label })}
            onClick={() => {
              setRetrying(true);
              void props.onRetry().finally(() => setRetrying(false));
            }}
          >
            {retrying ? gt("Retrying…") : gt("Retry")}
          </Button>
        ) : null}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            aria-label={gt("Details for {host}", { host: props.label })}
            render={<Button size="micro" variant="ghost" />}
          >
            <T>Details</T>
          </PopoverTrigger>
          <PopoverPopup side="bottom" align="end" width="lg" padding="compact">
            <p className="whitespace-pre-wrap break-words font-mono text-xs text-muted-foreground">
              {props.detail}
            </p>
          </PopoverPopup>
        </Popover>
        <Button
          size="icon-micro"
          variant="ghost"
          aria-label={gt("Dismiss device warning for {host}", { host: props.label })}
          onClick={() => {
            setOpen(false);
            setDismissedCause(cause);
          }}
        >
          <X />
        </Button>
      </span>
    </div>
  );
}

function groupDevices(state: DeviceServiceState) {
  const groups: Array<{ platform: DevicePlatform; devices: DeviceSummary[] }> = [];
  for (const platform of ["ios", "android"] as const) {
    const devices = state.devices
      .filter((device) => device.platform === platform)
      .toSorted(
        (a, b) =>
          Number(b.booted) - Number(a.booted) ||
          Number(b.isDefault === true) - Number(a.isDefault === true) ||
          a.name.localeCompare(b.name),
      );
    if (devices.length > 0) groups.push({ platform, devices });
  }
  return groups;
}
