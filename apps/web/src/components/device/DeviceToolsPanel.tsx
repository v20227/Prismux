import type { DeviceHubAccess } from "@prismux/client-runtime/state/deviceHubAccess";
import type {
  DeviceLogEntry,
  DeviceNetworkDiagnostics,
  DevicePermission,
  DeviceSummary,
  DeviceTextSize,
  EnvironmentId,
} from "@prismux/core-contracts";
import { ChevronDown, Globe, Keyboard, RefreshCw, ShieldCheck, Wifi, X } from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Input } from "~/components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { deviceEnvironment } from "~/state/device";
import { useAtomCommand } from "~/state/use-atom-command";
import type { DeviceControls } from "./useDeviceControls";
import { deviceEventLogAtom } from "./deviceHubAtoms";

const DEVICE_LOCALES: ReadonlyArray<{ value: string; label: string }> = [
  { value: "zh-CN", label: msg("Chinese (Simplified)") },
  { value: "zh-TW", label: msg("Chinese (Traditional)") },
  { value: "en-US", label: msg("English (US)") },
  { value: "ja-JP", label: msg("Japanese") },
  { value: "ko-KR", label: msg("Korean") },
  { value: "de-DE", label: msg("German") },
  { value: "fr-FR", label: msg("French") },
  { value: "es-ES", label: msg("Spanish") },
];

const TEXT_SIZES: ReadonlyArray<{ value: DeviceTextSize; label: string }> = [
  { value: "small", label: msg("Small") },
  { value: "default", label: msg("Default") },
  { value: "large", label: msg("Large") },
  { value: "extra-large", label: msg("Extra large") },
];

const COLOR_FILTERS = [
  { value: "none", label: msg("None") },
  { value: "grayscale", label: msg("Grayscale") },
  { value: "red-green", label: msg("Red / green (protanopia)") },
  { value: "green-red", label: msg("Green / red (deuteranopia)") },
  { value: "blue-yellow", label: msg("Blue / yellow (tritanopia)") },
] as const;

const ORIENTATIONS = [
  { value: "portrait", label: msg("Portrait") },
  { value: "landscape_left", label: msg("Landscape left") },
  { value: "portrait_upside_down", label: msg("Upside down") },
  { value: "landscape_right", label: msg("Landscape right") },
] as const;

const IOS_PERMISSIONS: ReadonlyArray<{ value: DevicePermission; label: string }> = [
  { value: "camera", label: msg("Camera") },
  { value: "microphone", label: msg("Microphone") },
  { value: "photos", label: msg("Photos") },
  { value: "contacts", label: msg("Contacts") },
  { value: "calendar", label: msg("Calendar") },
  { value: "reminders", label: msg("Reminders") },
  { value: "location", label: msg("Location") },
  { value: "notifications", label: msg("Notifications") },
  { value: "motion", label: msg("Motion") },
  { value: "media-library", label: msg("Media library") },
  { value: "faceid", label: msg("Face ID") },
];

const ANDROID_PERMISSIONS: ReadonlyArray<{ value: DevicePermission; label: string }> = [
  { value: "camera", label: msg("Camera") },
  { value: "microphone", label: msg("Microphone") },
  { value: "photos", label: msg("Photos") },
  { value: "contacts", label: msg("Contacts") },
  { value: "calendar", label: msg("Calendar") },
  { value: "location", label: msg("Location") },
  { value: "notifications", label: msg("Notifications") },
  { value: "motion", label: msg("Physical activity") },
];

const LOCATION_PRESETS = [
  {
    label: msg("San Francisco", { $context: "city name" }),
    latitude: 37.7749,
    longitude: -122.4194,
  },
  { label: msg("New York", { $context: "city name" }), latitude: 40.7128, longitude: -74.006 },
  { label: msg("London", { $context: "city name" }), latitude: 51.5074, longitude: -0.1278 },
  { label: msg("Stockholm", { $context: "city name" }), latitude: 59.3293, longitude: 18.0686 },
  { label: msg("Tokyo", { $context: "city name" }), latitude: 35.6762, longitude: 139.6503 },
] as const;

export function DeviceToolsPanel(props: {
  readonly environmentId?: EnvironmentId;
  readonly controls: DeviceControls;
  readonly hostDiagnostics: string | undefined;
  readonly device: DeviceSummary;
  readonly access: DeviceHubAccess | null;
  readonly axOverlay: boolean;
  readonly onAxOverlayChange: (enabled: boolean) => void;
  readonly onClose: () => void;
  readonly className?: string;
}) {
  const { device, controls } = props;
  const { detail, pending, refreshing, error, foregroundApp, disabled, act, refresh } = controls;
  const settings = detail?.settings;
  const isIos = device.platform === "ios";
  const gt = useGT();

  const normalizedLocale = settings?.locale
    ? (DEVICE_LOCALES.find(
        (opt) =>
          opt.value.toLowerCase() === settings.locale?.toLowerCase() ||
          opt.value.toLowerCase().startsWith(`${settings.locale?.toLowerCase()}-`),
      )?.value ?? settings.locale)
    : null;
  const localeOptions =
    normalizedLocale && !DEVICE_LOCALES.some((opt) => opt.value === normalizedLocale)
      ? [...DEVICE_LOCALES, { value: normalizedLocale, label: normalizedLocale }]
      : DEVICE_LOCALES;

  return (
    <div
      data-pmx-glass-zone="overlays"
      data-device-tools-panel="1"
      className={cn(
        "surface-glass flex min-h-0 flex-col border-border text-sm text-foreground",
        props.className,
      )}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/60 px-3">
        <span className="font-medium">
          <T>Tools</T>
        </span>
        {pending || refreshing ? <Spinner size="sm" /> : null}
        <div className="ml-auto flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt("Refresh device settings")}
                  disabled={refreshing}
                  onClick={() => void refresh()}
                />
              }
            >
              <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt("Refresh device settings")}</TooltipPopup>
          </Tooltip>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt("Close tools")}
            onClick={props.onClose}
          >
            <X />
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error ? (
          <p className="border-b bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
        ) : null}
        {detail === null && !error ? (
          <div className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground">
            <Spinner size="sm" /> <T>Reading device settings…</T>
          </div>
        ) : null}

        {props.hostDiagnostics ? (
          <Section title={gt("Host diagnostics")}>
            <p className="whitespace-pre-line text-xs text-muted-foreground">
              {props.hostDiagnostics}
            </p>
          </Section>
        ) : null}

        <Section title={gt("App", { $context: "section heading for the foreground app" })}>
          <Row label={gt("Foreground", { $context: "the app currently in the foreground" })}>
            <span className="truncate font-mono text-xs">{foregroundApp?.id ?? "-"}</span>
          </Row>
          {foregroundApp ? (
            <div className="flex gap-1.5">
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void act({ type: "terminateApp", appId: foregroundApp.id })}
              >
                <T>Terminate</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void act({ type: "launchApp", appId: foregroundApp.id })}
              >
                <T>Relaunch</T>
              </Button>
            </div>
          ) : null}
          <SubmitRow
            placeholder={gt("https://… or myapp://")}
            action={gt("Open", { $context: "verb, opens a URL" })}
            disabled={disabled}
            onSubmit={(url) => act({ type: "openUrl", url })}
          />
          <SubmitRow
            placeholder={isIos ? gt("Bundle ID to launch") : gt("Package name to launch")}
            action={gt("Launch", { $context: "verb, launches an app" })}
            disabled={disabled}
            onSubmit={(appId) => act({ type: "launchApp", appId })}
          />
        </Section>

        <Section title={isIos ? gt("Simulator") : gt("Emulator")}>
          <Row label={gt("Appearance")}>
            <ToggleGroup
              aria-label={gt("Appearance")}
              value={settings?.appearance ? [settings.appearance] : []}
              disabled={disabled}
              onValueChange={(value) => {
                const next = value[0];
                if (next === "light" || next === "dark")
                  void act({ type: "setAppearance", value: next });
              }}
            >
              <Toggle value="light">
                <T context="appearance mode">Light</T>
              </Toggle>
              <Toggle value="dark">
                <T context="appearance mode">Dark</T>
              </Toggle>
            </ToggleGroup>
          </Row>
          <Row label={gt("Language")}>
            <ChoiceSelect
              ariaLabel={gt("System language")}
              value={normalizedLocale}
              placeholder={gt("Follow app")}
              options={localeOptions}
              disabled={disabled}
              onChange={(locale) => act({ type: "setLocale", locale })}
            />
          </Row>
          <Row label={gt("Text size")}>
            <ChoiceSelect
              ariaLabel={gt("Text size")}
              value={settings?.textSize ?? null}
              options={TEXT_SIZES}
              disabled={disabled}
              onChange={(value) => act({ type: "setTextSize", value })}
            />
          </Row>
          {isIos ? (
            <>
              <Row label="Liquid Glass">
                <ToggleGroup
                  aria-label="Liquid Glass"
                  value={settings?.liquidGlass ? [settings.liquidGlass] : []}
                  disabled={disabled || settings?.liquidGlass === undefined}
                  onValueChange={(value) => {
                    const next = value[0];
                    if (next === "clear" || next === "tinted") {
                      void act({ type: "setLiquidGlass", value: next });
                    }
                  }}
                >
                  <Toggle value="clear">
                    <T context="Liquid Glass style">Clear</T>
                  </Toggle>
                  <Toggle value="tinted">
                    <T context="Liquid Glass style">Tinted</T>
                  </Toggle>
                </ToggleGroup>
              </Row>
              <Row label={gt("Color filter")}>
                <ChoiceSelect
                  ariaLabel={gt("Color filter")}
                  value={settings?.colorFilter ?? null}
                  options={COLOR_FILTERS}
                  disabled={disabled}
                  onChange={(value) => act({ type: "setColorFilter", value })}
                />
              </Row>
            </>
          ) : (
            <>
              <Row label={gt("Orientation")}>
                <ChoiceSelect
                  ariaLabel={gt("Orientation")}
                  value={settings?.orientation ?? null}
                  placeholder={gt("Rotate to…")}
                  options={ORIENTATIONS}
                  disabled={disabled}
                  onChange={(value) => act({ type: "setOrientation", value })}
                />
              </Row>
              {settings?.activeIme !== undefined ? (
                <Row label={gt("Keyboard")}>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="max-w-24 truncate font-mono text-3xs text-muted-foreground" />
                        }
                      >
                        {settings.activeIme.split("/").at(0) ?? settings.activeIme}
                      </TooltipTrigger>
                      <TooltipPopup side="left">{settings.activeIme}</TooltipPopup>
                    </Tooltip>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      onClick={() => void act({ type: "restoreIme" })}
                    >
                      <Keyboard className="size-3" />
                      <span>{gt("Restore")}</span>
                    </Button>
                  </div>
                </Row>
              ) : null}
              {settings?.rootEnabled !== undefined ? (
                <Row label={gt("Privileges")}>
                  <Badge variant={settings.rootEnabled ? "secondary" : "outline"} size="sm">
                    <ShieldCheck className="size-3" />
                    <span>{settings.rootEnabled ? gt("Root (uid 0)") : gt("Standard user")}</span>
                  </Badge>
                </Row>
              ) : null}
            </>
          )}
          <SwitchRow
            label={gt("Reduce Motion")}
            checked={settings?.reduceMotion}
            disabled={disabled}
            onChange={(value) => act({ type: "setToggle", setting: "reduceMotion", value })}
          />
          {isIos ? (
            <>
              <SwitchRow
                label={gt("Increase Contrast")}
                checked={settings?.increaseContrast}
                disabled={disabled}
                onChange={(value) => act({ type: "setToggle", setting: "increaseContrast", value })}
              />
              <SwitchRow
                label={gt("Reduce Transparency")}
                checked={settings?.reduceTransparency}
                disabled={disabled}
                onChange={(value) =>
                  act({ type: "setToggle", setting: "reduceTransparency", value })
                }
              />
              <SwitchRow
                label={gt("Show Borders")}
                checked={settings?.showBorders}
                disabled={disabled}
                onChange={(value) => act({ type: "setToggle", setting: "showBorders", value })}
              />
              <SwitchRow
                label="VoiceOver"
                checked={settings?.voiceOver}
                disabled={disabled}
                onChange={(value) => act({ type: "setToggle", setting: "voiceOver", value })}
              />
            </>
          ) : null}
        </Section>

        {!isIos ? (
          <AndroidNetworkSection
            networkEnabled={settings?.networkEnabled}
            diagnostics={settings?.networkDiagnostics}
            disabled={disabled}
            onToggleNetwork={(value) =>
              act({ type: "setToggle", setting: "networkEnabled", value })
            }
            onSyncHostProxy={() => act({ type: "syncHostProxy" })}
            onSetProxy={(proxy) => act({ type: "setProxy", proxy })}
            onReversePort={(devicePort, hostPort) =>
              act({ type: "reversePort", devicePort, hostPort })
            }
            onRemoveReversePort={(devicePort) => act({ type: "removeReversePort", devicePort })}
          />
        ) : null}

        <Section title={gt("Accessibility")}>
          <SwitchRow
            label={gt("Overlay element frames")}
            checked={props.axOverlay}
            disabled={props.access === null}
            onChange={(value) => {
              props.onAxOverlayChange(value);
              return Promise.resolve();
            }}
          />
        </Section>

        <LocationSection
          location={settings?.location ?? null}
          disabled={disabled}
          canClear={isIos}
          onSet={(latitude, longitude) => act({ type: "setLocation", latitude, longitude })}
          onClear={() => act({ type: "clearLocation" })}
        />

        <PermissionsSection
          permissions={isIos ? IOS_PERMISSIONS : ANDROID_PERMISSIONS}
          canReset={isIos}
          defaultAppId={foregroundApp?.id ?? ""}
          disabled={disabled}
          onDecide={(appId, permission, decision) =>
            act({ type: "setPermission", appId, permission, decision })
          }
        />

        {isIos ? (
          <Section title={gt("Push notification")}>
            <SubmitRow
              placeholder={gt("Alert text")}
              action={gt("Send", { $context: "verb, sends a push notification" })}
              disabled={disabled || !foregroundApp}
              onSubmit={(payload) =>
                foregroundApp
                  ? act({ type: "sendPush", appId: foregroundApp.id, payload })
                  : Promise.resolve(false)
              }
            />
            {!foregroundApp ? (
              <p className="text-xs text-muted-foreground">
                <T>Open an app first.</T>
              </p>
            ) : null}
          </Section>
        ) : null}

        {isIos && props.access ? <EventLogSection access={props.access} device={device} /> : null}
        {!isIos && props.environmentId ? (
          <AndroidLogcatSection environmentId={props.environmentId} device={device} />
        ) : null}
      </div>
    </div>
  );
}

function AndroidLogcatSection(props: {
  readonly environmentId: EnvironmentId;
  readonly device: DeviceSummary;
}) {
  const logsCmd = useAtomCommand(deviceEnvironment.logs, { reportFailure: false });
  const [filter, setFilter] = useState("");
  const [entries, setEntries] = useState<ReadonlyArray<DeviceLogEntry>>([]);
  const [loading, setLoading] = useState(false);

  const pollKey = `${props.environmentId}\u0000${props.device.hostId}\u0000${props.device.id}\u0000${filter}`;
  const requestLogs = useEffectEvent((_key: string, isCancelled: () => boolean) => {
    void logsCmd({
      environmentId: props.environmentId,
      input: {
        hostId: props.device.hostId,
        deviceId: props.device.id,
        platform: "android",
        limit: 80,
        ...(filter.trim() ? { filter: filter.trim() } : {}),
      },
    }).then((result) => {
      if (isCancelled()) return;
      setLoading(false);
      if (result._tag === "Success") {
        setEntries(result.value.entries);
      }
    });
  });

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- polls Android logcat every 5s while Tools drawer is mounted
  useEffect(() => {
    let cancelled = false;
    const isCancelled = () => cancelled;
    requestLogs(pollKey, isCancelled);
    const timer = window.setInterval(() => requestLogs(pollKey, isCancelled), 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pollKey]);

  const handleManualRefresh = () => {
    setLoading(true);
    requestLogs(pollKey, () => false);
  };

  const gt = useGT();
  return (
    <Section title={gt("Android Logcat")}>
      <div className="flex items-center gap-1.5">
        <Input
          size="compact"
          font="mono"
          className="min-w-0 flex-1"
          placeholder={gt("Filter by tag or message")}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="outline"
                disabled={loading}
                aria-label={gt("Refresh Logcat")}
                onClick={handleManualRefresh}
              />
            }
          >
            {loading ? <Spinner size="xs" /> : <RefreshCw className="size-3" />}
          </TooltipTrigger>
          <TooltipPopup side="left">{gt("Refresh Logcat")}</TooltipPopup>
        </Tooltip>
      </div>
      <div className="max-h-52 overflow-y-auto rounded-md border border-border/50 bg-muted/20 p-2 font-mono text-3xs leading-relaxed">
        {entries.length === 0 ? (
          <div className="text-muted-foreground">
            {loading ? gt("Reading Logcat…") : gt("No matching Logcat output")}
          </div>
        ) : (
          entries.map((entry) => (
            <div
              key={`${entry.timestamp}-${entry.level}-${entry.tag}-${entry.message}`}
              className={cn(
                "break-all",
                entry.level === "E" || entry.level === "F"
                  ? "text-destructive"
                  : entry.level === "W"
                    ? "text-warning-foreground"
                    : "text-foreground/85",
              )}
            >
              <span className="opacity-60">{entry.timestamp ? `${entry.timestamp} ` : ""}</span>
              <span className="font-semibold">
                {entry.level}/{entry.tag}:
              </span>{" "}
              {entry.message}
            </div>
          ))
        )}
      </div>
    </Section>
  );
}

function AndroidNetworkSection(props: {
  readonly networkEnabled: boolean | undefined;
  readonly diagnostics: DeviceNetworkDiagnostics | undefined;
  readonly disabled: boolean;
  readonly onToggleNetwork: (value: boolean) => Promise<unknown>;
  readonly onSyncHostProxy: () => Promise<unknown>;
  readonly onSetProxy: (proxy: string | null) => Promise<boolean>;
  readonly onReversePort: (devicePort: number, hostPort?: number) => Promise<boolean>;
  readonly onRemoveReversePort: (devicePort: number) => Promise<unknown>;
}) {
  const gt = useGT();
  const [proxyInput, setProxyInput] = useState("");
  const [portInput, setPortInput] = useState("");
  const activeNetworkLabel = (() => {
    switch (props.diagnostics?.activeNetwork) {
      case "wifi":
        return gt("Wi-Fi");
      case "mobile":
        return gt("Mobile data");
      case "ethernet":
        return gt("Ethernet");
      case "none":
        return gt("Offline");
      default:
        return gt("Unknown");
    }
  })();
  const reversePorts = props.diagnostics?.reversePorts ?? [];

  const submitReversePort = () => {
    const parsed = Number.parseInt(portInput.trim(), 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return;
    void props.onReversePort(parsed, parsed).then((ok) => {
      if (ok) setPortInput("");
    });
  };

  return (
    <Section title={gt("Network & Proxy")}>
      <SwitchRow
        label={gt("Network")}
        checked={props.networkEnabled}
        disabled={props.disabled}
        onChange={props.onToggleNetwork}
      />
      <Row label={gt("Active link")}>
        <Badge
          variant={props.diagnostics?.activeNetwork === "none" ? "outline" : "secondary"}
          size="sm"
        >
          <Wifi className="size-3" />
          <span>{activeNetworkLabel}</span>
        </Badge>
      </Row>
      <Row label={gt("HTTP proxy")}>
        <span className="max-w-36 truncate font-mono text-2xs text-foreground">
          {props.diagnostics?.httpProxy ?? gt("Direct (none)")}
        </span>
      </Row>
      {props.diagnostics?.hostProxyDetected ? (
        <Row label={gt("Host proxy")}>
          <span className="max-w-36 truncate font-mono text-2xs text-muted-foreground">
            {props.diagnostics.hostProxyDetected}
          </span>
        </Row>
      ) : null}
      <div className="flex flex-wrap gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={props.disabled}
          onClick={() => void props.onSyncHostProxy()}
        >
          <Globe className="size-3" />
          <span>{gt("Sync host proxy")}</span>
        </Button>
        {props.diagnostics?.httpProxy ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => void props.onSetProxy(null)}
          >
            <T context="verb, clears proxy">Clear proxy</T>
          </Button>
        ) : null}
      </div>
      <form
        className="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmed = proxyInput.trim();
          if (!trimmed) return;
          void props.onSetProxy(trimmed).then((ok) => {
            if (ok) setProxyInput("");
          });
        }}
      >
        <Input
          size="compact"
          font="mono"
          className="min-w-0 flex-1"
          placeholder="10.0.2.2:7890"
          value={proxyInput}
          disabled={props.disabled}
          onChange={(event) => setProxyInput(event.target.value)}
        />
        <Button
          type="submit"
          size="xs"
          variant="outline"
          disabled={props.disabled || proxyInput.trim().length === 0}
        >
          <T context="verb, applies proxy">Set</T>
        </Button>
      </form>
      <form
        className="flex gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          submitReversePort();
        }}
      >
        <Input
          size="compact"
          font="mono"
          className="min-w-0 flex-1"
          inputMode="numeric"
          placeholder={gt("Forward host port (e.g. 3000)")}
          value={portInput}
          disabled={props.disabled}
          onChange={(event) => setPortInput(event.target.value)}
        />
        <Button
          type="submit"
          size="xs"
          variant="outline"
          disabled={props.disabled || !/^\d{1,5}$/.test(portInput.trim())}
        >
          <T>Forward</T>
        </Button>
      </form>
      {reversePorts.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {reversePorts.map((spec) => {
            const portMatch = /tcp:(\d+)/u.exec(spec);
            const portNum = portMatch ? Number.parseInt(portMatch[1]!, 10) : null;
            return (
              <span
                key={spec}
                className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-3xs text-foreground"
              >
                <span>{spec}</span>
                {portNum !== null ? (
                  <button
                    type="button"
                    aria-label={gt("Remove port forward {port}", { port: portNum })}
                    disabled={props.disabled}
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => void props.onRemoveReversePort(portNum)}
                  >
                    <X className="size-2.5" />
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}
    </Section>
  );
}

function Section(props: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-b px-3 py-2.5 last:border-b-0">
      <h3 className="text-xs font-medium text-muted-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

function Row(props: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-3">
      <span className="shrink-0 text-xs text-muted-foreground">{props.label}</span>
      <div className="flex min-w-0 items-center justify-end">{props.children}</div>
    </div>
  );
}

function SwitchRow(props: {
  readonly label: string;
  readonly checked: boolean | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: boolean) => Promise<unknown>;
}) {
  return (
    <Row label={props.label}>
      <Switch
        size="sm"
        aria-label={props.label}
        checked={props.checked ?? false}
        disabled={props.disabled || props.checked === undefined}
        onCheckedChange={(checked) => void props.onChange(checked)}
      />
    </Row>
  );
}

function ChoiceSelect<V extends string>(props: {
  readonly ariaLabel: string;
  readonly value: V | null;
  readonly options: ReadonlyArray<{ readonly value: V; readonly label: string }>;
  readonly disabled: boolean;
  readonly placeholder?: string;
  readonly onChange: (value: V) => Promise<unknown>;
}) {
  const gt = useGT();
  const m = useMessages();
  const current = props.options.find((option) => option.value === props.value);
  return (
    <Select
      value={props.value}
      disabled={props.disabled}
      onValueChange={(value) => {
        if (value !== null && value !== props.value) void props.onChange(value as V);
      }}
    >
      <SelectTrigger size="xs" className="w-40" aria-label={props.ariaLabel}>
        <SelectValue>
          {current ? (
            m(current.label)
          ) : (
            <span className="text-muted-foreground">{props.placeholder ?? gt("Unknown")}</span>
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {props.options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {m(option.label)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function SubmitRow(props: {
  readonly placeholder: string;
  readonly action: string;
  readonly disabled: boolean;
  readonly onSubmit: (value: string) => Promise<boolean>;
}) {
  const [value, setValue] = useState("");
  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    void props.onSubmit(trimmed).then((sent) => {
      if (sent) setValue("");
    });
  };
  return (
    <form
      className="flex gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Input
        size="compact"
        font="mono"
        className="min-w-0 flex-1"
        placeholder={props.placeholder}
        value={value}
        disabled={props.disabled}
        onChange={(event) => setValue(event.target.value)}
      />
      <Button
        type="submit"
        size="xs"
        variant="outline"
        disabled={props.disabled || value.trim().length === 0}
      >
        {props.action}
      </Button>
    </form>
  );
}

function LocationSection(props: {
  readonly location: { readonly latitude: number; readonly longitude: number } | null;
  readonly disabled: boolean;
  readonly canClear: boolean;
  readonly onSet: (latitude: number, longitude: number) => Promise<unknown>;
  readonly onClear: () => Promise<unknown>;
}) {
  const gt = useGT();
  const m = useMessages();
  const [latitude, setLatitude] = useState(props.location ? String(props.location.latitude) : "");
  const [longitude, setLongitude] = useState(
    props.location ? String(props.location.longitude) : "",
  );
  const [syncedLocationKey, setSyncedLocationKey] = useState(
    props.location ? `${props.location.latitude},${props.location.longitude}` : "",
  );

  const nextLocationKey = props.location
    ? `${props.location.latitude},${props.location.longitude}`
    : "";
  if (nextLocationKey !== syncedLocationKey) {
    setSyncedLocationKey(nextLocationKey);
    setLatitude(props.location ? String(props.location.latitude) : "");
    setLongitude(props.location ? String(props.location.longitude) : "");
  }

  const matchedPreset = props.location
    ? LOCATION_PRESETS.find(
        (preset) =>
          Math.abs(preset.latitude - props.location!.latitude) < 0.001 &&
          Math.abs(preset.longitude - props.location!.longitude) < 0.001,
      )
    : undefined;
  const selectValue = matchedPreset?.label ?? null;

  const parsed = { latitude: Number(latitude), longitude: Number(longitude) };
  const valid =
    latitude.trim() !== "" &&
    longitude.trim() !== "" &&
    Math.abs(parsed.latitude) <= 90 &&
    Math.abs(parsed.longitude) <= 180;
  return (
    <Section title={gt("Location")}>
      <div className="flex gap-1.5">
        <Input
          size="compact"
          font="mono"
          className="min-w-0 flex-1"
          placeholder={gt("Latitude")}
          inputMode="decimal"
          value={latitude}
          disabled={props.disabled}
          onChange={(event) => setLatitude(event.target.value)}
        />
        <Input
          size="compact"
          font="mono"
          className="min-w-0 flex-1"
          placeholder={gt("Longitude")}
          inputMode="decimal"
          value={longitude}
          disabled={props.disabled}
          onChange={(event) => setLongitude(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Select<string | null>
          value={selectValue}
          disabled={props.disabled}
          onValueChange={(value) => {
            const preset = LOCATION_PRESETS.find((candidate) => candidate.label === value);
            if (!preset) return;
            setLatitude(String(preset.latitude));
            setLongitude(String(preset.longitude));
            void props.onSet(preset.latitude, preset.longitude);
          }}
        >
          <SelectTrigger size="xs" className="w-32" aria-label={gt("Location preset")}>
            <SelectValue>
              {matchedPreset ? (
                m(matchedPreset.label)
              ) : props.location ? (
                <span>{gt("Custom")}</span>
              ) : (
                <span className="text-muted-foreground">
                  <T>Preset…</T>
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            {LOCATION_PRESETS.map((preset) => (
              <SelectItem key={preset.label} value={preset.label}>
                {m(preset.label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button
          size="xs"
          variant="outline"
          disabled={props.disabled || !valid}
          onClick={() => void props.onSet(parsed.latitude, parsed.longitude)}
        >
          <T context="verb, applies the location">Set</T>
        </Button>
        {props.canClear ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={props.disabled}
            onClick={() => {
              setLatitude("");
              setLongitude("");
              void props.onClear();
            }}
          >
            <T context="verb, clears the location">Clear</T>
          </Button>
        ) : null}
      </div>
    </Section>
  );
}

function PermissionsSection(props: {
  readonly permissions: ReadonlyArray<{ value: DevicePermission; label: string }>;
  readonly canReset: boolean;
  readonly defaultAppId: string;
  readonly disabled: boolean;
  readonly onDecide: (
    appId: string,
    permission: DevicePermission,
    decision: "grant" | "revoke" | "reset",
  ) => Promise<unknown>;
}) {
  const gt = useGT();
  const [appId, setAppId] = useState("");
  const [permission, setPermission] = useState<DevicePermission>("camera");
  const resolvedAppId = appId.trim() || props.defaultAppId;
  const decide = (decision: "grant" | "revoke" | "reset") =>
    void props.onDecide(resolvedAppId, permission, decision);
  return (
    <Section title={gt("Permissions")}>
      <Input
        size="compact"
        font="mono"
        placeholder={props.defaultAppId || gt("App ID")}
        value={appId}
        disabled={props.disabled}
        onChange={(event) => setAppId(event.target.value)}
      />
      <div className="flex flex-wrap items-center gap-1.5">
        <ChoiceSelect
          ariaLabel={gt("Permission")}
          value={permission}
          options={props.permissions}
          disabled={props.disabled}
          onChange={(value) => {
            setPermission(value);
            return Promise.resolve();
          }}
        />
        <Button
          size="xs"
          variant="outline"
          disabled={props.disabled || !resolvedAppId}
          onClick={() => decide("grant")}
        >
          <T>Grant</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={props.disabled || !resolvedAppId}
          onClick={() => decide("revoke")}
        >
          <T>Revoke</T>
        </Button>
        {props.canReset ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={props.disabled || !resolvedAppId}
            onClick={() => decide("reset")}
          >
            <T context="verb, resets the permission">Reset</T>
          </Button>
        ) : null}
      </div>
    </Section>
  );
}

function EventLogSection(props: {
  readonly access: DeviceHubAccess;
  readonly device: DeviceSummary;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 border-b px-3 py-2.5 text-left text-xs font-medium text-muted-foreground">
        <T>Event log</T>
        <ChevronDown
          className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")}
        />
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <EventLogEntries access={props.access} device={props.device} />
      </CollapsiblePanel>
    </Collapsible>
  );
}

// The panel unmounts while closed, so the log streams only while it is open.
function EventLogEntries(props: {
  readonly access: DeviceHubAccess;
  readonly device: DeviceSummary;
}) {
  const entries = useAtomValue(
    deviceEventLogAtom({
      access: props.access,
      platform: props.device.platform,
      deviceId: props.device.id,
    }),
  );
  return (
    <ol className="max-h-64 overflow-y-auto px-3 py-2 font-mono text-2xs leading-relaxed">
      {entries.length === 0 ? (
        <li className="text-muted-foreground">
          <T>No events yet.</T>
        </li>
      ) : (
        entries.map((entry) => (
          <li key={entry.id} className="flex gap-2">
            <span className="shrink-0 text-muted-foreground">{entry.timestamp.slice(11, 19)}</span>
            <span className="truncate">{entry.summary}</span>
          </li>
        ))
      )}
    </ol>
  );
}
