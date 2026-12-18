import { thrownErrorMessage } from "@prismux/client-runtime/errors";
import { m } from "~/i18n/messages";
import { getI18nSnapshot, subscribeI18n } from "~/i18n/runtime";
import * as Schema from "effect/Schema";
import type {
  DeviceControlState,
  DeviceHostSummary,
  DeviceSessionActivity,
  DeviceSummary,
  EnvironmentId,
  ThreadId,
} from "@prismux/core-contracts";
import { Power, RefreshCw, ShieldAlert, ShieldCheck, Store } from "lucide-react";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import {
  captureDeviceScreenshot,
  DeviceScreenshotError,
} from "@prismux/client-runtime/device/screenshot";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { deviceEnvironment, refreshDeviceHubAccess, useDeviceHubAccess } from "~/state/device";
import { useAtomCommand } from "~/state/use-atom-command";
import { resolveDeviceControlOwner } from "./DeviceControlBanner";
import { DeviceControlsRail } from "./DeviceControlsRail";
import { mapAppLocaleToDeviceBcp47 } from "./DeviceSetup";
import { DeviceStreamView } from "./DeviceStreamView";
import { DeviceToolsPanel } from "./DeviceToolsPanel";
import { useDeviceControls } from "./useDeviceControls";

export { mapAppLocaleToDeviceBcp47 };

const isDeviceScreenshotError = Schema.is(DeviceScreenshotError);

const DOWNLOAD_URL_LIFETIME_MS = 60_000;

export function DeviceWorkspace(props: {
  environmentId: EnvironmentId;
  threadId?: ThreadId;
  device: DeviceSummary;
  hostLabel: string;
  hostKind: DeviceHostSummary["kind"] | undefined;
  hostDiagnostics: string | undefined;
  controlState?: DeviceControlState | undefined;
  sessionActivity?: DeviceSessionActivity | undefined;
  visible: boolean;
  onFloat: () => void;
  onClose: () => void;
  onPowerOff: () => void;
}) {
  const gt = useGT();
  const [toolsOpen, setToolsOpen] = useState(false);
  const [axOverlay, setAxOverlay] = useState(false);
  const [screenshotPending, setScreenshotPending] = useState(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);
  const [pendingCloseKind, setPendingCloseKind] = useState<"close" | "powerOff" | null>(null);
  const [controlPending, setControlPending] = useState(false);
  const [streamResetNonce, setStreamResetNonce] = useState(0);
  const setControlCmd = useAtomCommand(deviceEnvironment.setControl, { reportFailure: false });
  const i18nSnapshot = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  const syncedLocaleRef = useRef<string | null>(null);

  const controlOwner = resolveDeviceControlOwner(props.controlState, props.sessionActivity);
  const isAiActive = controlOwner === "agent";

  const toggleControlMode = (controlMode: "ai" | "user") => {
    if (!props.threadId || controlPending) return;
    setControlPending(true);
    void setControlCmd({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        hostId: props.device.hostId,
        deviceId: props.device.id,
        controlMode,
      },
    }).finally(() => {
      setControlPending(false);
    });
  };

  const requestClose = (kind: "close" | "powerOff") => {
    if (isAiActive) {
      setPendingCloseKind(kind);
      return;
    }
    if (kind === "powerOff") props.onPowerOff();
    else props.onClose();
  };
  // A capture always finishes, even if the panel hides or closes meanwhile; the user asked for it.
  const capturing = useRef(false);
  const access = useDeviceHubAccess(props.environmentId, props.device.hostId);
  // Settings and tools run commands on the device's own machine, which Expo and Simlock do not expose.
  const runsHostCommands = props.hostKind === "local" || props.hostKind === "ssh";
  const controls = useDeviceControls({
    ...props,
    access,
    visible: props.visible && runsHostCommands,
    toolsOpen,
  });

  // Follow Prismux's primary UI language automatically when opening or changing app language.
  const deviceLocale = controls.detail?.settings.locale;
  const hasDetail = controls.detail !== null;
  const targetBcp47 = mapAppLocaleToDeviceBcp47(i18nSnapshot.locale);
  const localeSyncKey = `${props.device.hostId}:${props.device.id}:${targetBcp47}`;
  const syncLocaleToDevice = useEffectEvent((syncKey: string, locale: string) => {
    if (syncedLocaleRef.current === syncKey) return;
    syncedLocaleRef.current = syncKey;
    const currentBase = deviceLocale?.toLowerCase().split(/[-_]/u)[0];
    const targetBase = locale.toLowerCase().split(/[-_]/u)[0];
    if (currentBase && currentBase === targetBase) return;
    void controls.act({ type: "setLocale", locale }).then((ok) => {
      if (!ok && syncedLocaleRef.current === syncKey) {
        syncedLocaleRef.current = null;
      }
    });
  });
  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- syncs Prismux active UI language to the running emulator via host command
  useEffect(() => {
    if (!props.visible || !runsHostCommands || !hasDetail) return;
    syncLocaleToDevice(localeSyncKey, targetBcp47);
  }, [props.visible, runsHostCommands, hasDetail, localeSyncKey, targetBcp47]);

  const saveScreenshot = () => {
    if (!access || capturing.current || !props.visible) return;
    capturing.current = true;
    setScreenshotPending(true);
    setScreenshotError(null);
    return captureDeviceScreenshot(
      { access, platform: props.device.platform, deviceId: props.device.id },
      // Never aborted: see `capturing` above.
      new AbortController().signal,
    )
      .then((image) => {
        const url = URL.createObjectURL(image);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${props.device.name.replace(/[^a-z0-9-]/gi, "-")}-${Date.now()}.png`;
        document.body.append(link);
        link.click();
        link.remove();
        // The browser reads the blob after the click returns.
        window.setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_URL_LIFETIME_MS);
      })
      .catch((cause: unknown) => {
        if (isDeviceScreenshotError(cause) && cause.status === 401)
          refreshDeviceHubAccess(props.environmentId);
        setScreenshotError(
          thrownErrorMessage(cause, m) ?? gt("Screenshot capture failed. Try again."),
        );
      })
      .finally(() => {
        capturing.current = false;
        setScreenshotPending(false);
      });
  };
  return (
    <>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Compact tri-mode running header: status, active image edition badge, quick reconnect, and Stop Emulator action */}
        <div
          data-device-workspace-header="1"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-background/80 px-3 py-1.5 text-xs backdrop-blur-sm [[data-pmx-glass='1']_&]:border-white/15 [[data-pmx-glass='1']_&]:bg-card/35"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span aria-hidden className="size-2 shrink-0 rounded-full bg-success shadow-xs" />
            <span className="truncate font-medium text-foreground">{props.device.name}</span>
            {props.device.platform === "android" && !props.device.physical ? (
              props.device.hasPlayStore ? (
                <Badge size="sm" variant="outline">
                  <Store className="size-2.5" />
                  <span>{gt("Google Play")}</span>
                </Badge>
              ) : props.device.supportsRoot !== false ? (
                <Badge size="sm" variant="outline">
                  <ShieldCheck className="size-2.5" />
                  <span>{gt("Root")}</span>
                </Badge>
              ) : null
            ) : null}
            <span className="hidden shrink-0 text-2xs text-muted-foreground @[340px]:inline">
              {props.device.version}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={isAiActive}
                    aria-label={gt("Reconnect video stream")}
                    onClick={() => setStreamResetNonce((n) => n + 1)}
                  />
                }
              >
                <RefreshCw className="size-3.5" />
              </TooltipTrigger>
              <TooltipPopup side="bottom">{gt("Reconnect video stream")}</TooltipPopup>
            </Tooltip>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={isAiActive}
              data-device-power-off-button="1"
              onClick={() => requestClose("powerOff")}
            >
              <Power className="size-3" />
              <span>
                {props.hostKind === "simlock" ? gt("Return device") : gt("Stop emulator")}
              </span>
            </Button>
          </div>
        </div>
        {pendingCloseKind ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-foreground"
          >
            <span className="flex items-center gap-1.5 font-medium text-destructive">
              <ShieldAlert className="size-3.5 shrink-0" />
              <span>
                {pendingCloseKind === "powerOff"
                  ? gt("AI is currently debugging this device. Stop and power it off anyway?")
                  : gt("AI is currently debugging this device. Close the panel anyway?")}
              </span>
            </span>
            <div className="flex items-center gap-1.5">
              <Button size="xs" variant="outline" onClick={() => setPendingCloseKind(null)}>
                {gt("Keep watching")}
              </Button>
              <Button
                size="xs"
                variant="destructive"
                onClick={() => {
                  const kind = pendingCloseKind;
                  setPendingCloseKind(null);
                  if (kind === "powerOff") props.onPowerOff();
                  else props.onClose();
                }}
              >
                {gt("Confirm stop")}
              </Button>
            </div>
          </div>
        ) : null}
        {screenshotError || (controls.error && !toolsOpen) ? (
          <p role="alert" className="px-3 py-2 text-xs text-destructive">
            {screenshotError ?? controls.error}
          </p>
        ) : null}
        <div className="min-h-0 flex-1">
          <DeviceStreamView
            key={streamResetNonce}
            environmentId={props.environmentId}
            platform={props.device.platform}
            deviceName={props.device.name}
            deviceDescription={`${props.hostLabel} · ${props.device.version}`}
            deviceId={props.device.id}
            hostId={props.device.hostId}
            visible={props.visible}
            serveSimOnly={props.hostKind === "simlock"}
            axOverlay={axOverlay}
            controlOwner={controlOwner}
            controlState={props.controlState}
            sessionActivity={props.sessionActivity}
            controlPending={controlPending}
            onRequestTakeOver={props.threadId ? () => toggleControlMode("user") : undefined}
            onReturnToAgent={props.threadId ? () => toggleControlMode("ai") : undefined}
            onInputText={
              runsHostCommands ? (text) => controls.act({ type: "inputText", text }) : undefined
            }
            aiTouchIndicator={
              props.controlState?.lastTouch ?? props.sessionActivity?.lastTouch ?? null
            }
            allowPhoneView
            renderControls={(view) => (
              <DeviceControlsRail
                platform={props.device.platform}
                hostKind={props.hostKind}
                handle={view.handle}
                view={view}
                controls={controls}
                locked={isAiActive}
                screenshotPending={screenshotPending}
                onScreenshot={() => void saveScreenshot()}
                toolsOpen={toolsOpen && !isAiActive}
                onTools={() => setToolsOpen(!toolsOpen)}
                onFloat={props.onFloat}
                onClose={() => requestClose("close")}
                onPowerOff={() => requestClose("powerOff")}
              />
            )}
          />
        </div>
      </div>
      {toolsOpen && !isAiActive ? (
        <DeviceToolsPanel
          environmentId={props.environmentId}
          device={props.device}
          controls={controls}
          hostDiagnostics={props.hostDiagnostics}
          access={access}
          axOverlay={axOverlay}
          onAxOverlayChange={setAxOverlay}
          onClose={() => setToolsOpen(false)}
          className="absolute inset-y-0 right-0 z-10 w-full max-w-72 border-l shadow-lg @[700px]:static @[700px]:w-72 @[700px]:shrink-0 @[700px]:shadow-none"
        />
      ) : null}
    </>
  );
}
