import type {
  DeviceBootstrapState,
  DeviceBootstrapStepStatus,
  DeviceImageVariant,
  DeviceServiceState,
  EnvironmentId,
} from "@prismux/core-contracts";
import { useAtomMount } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import {
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleAlert,
  Download,
  FolderOpen,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Store,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { deviceBootstrapProbeAtom, deviceEnvironment } from "~/state/device";
import { formatEnvironmentQueryError } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";

function stepStatusVariant(
  status: DeviceBootstrapStepStatus,
): "secondary" | "outline" | "default" | "destructive" {
  switch (status) {
    case "done":
      return "secondary";
    case "running":
      return "default";
    case "failed":
      return "destructive";
    default:
      return "outline";
  }
}

function StepIcon({ status }: { readonly status: DeviceBootstrapStepStatus }) {
  if (status === "done") return <CheckCircle2 className="size-3.5 shrink-0 text-success" />;
  if (status === "running") {
    return <Loader2 className="size-3.5 shrink-0 animate-spin text-primary" />;
  }
  if (status === "failed") return <CircleAlert className="size-3.5 shrink-0 text-destructive" />;
  return <Circle className="size-3.5 shrink-0 text-muted-foreground/60" />;
}

function resolveActiveVariantFromState(
  state: DeviceServiceState,
  bootstrap: DeviceBootstrapState | null,
): DeviceImageVariant | null {
  if (bootstrap?.activeImageVariant) return bootstrap.activeImageVariant;
  const androidEmulators = state.devices.filter(
    (device) => device.hostId === "local" && device.platform === "android" && !device.physical,
  );
  const preferred =
    androidEmulators.find((device) => device.booted) ??
    androidEmulators.find((device) => device.isDefault) ??
    androidEmulators[0];
  if (!preferred) return null;
  return preferred.hasPlayStore ? "playstore" : "root";
}

export function DeviceBootstrapPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly state: DeviceServiceState;
  readonly compact?: boolean;
  readonly collapsible?: boolean;
  readonly onCompleted?: () => void;
}) {
  const gt = useGT();
  const inspectCmd = useAtomCommand(deviceEnvironment.bootstrapInspect, { reportFailure: false });
  const bootstrapCmd = useAtomCommand(deviceEnvironment.bootstrap, { reportFailure: false });
  const listCmd = useAtomCommand(deviceEnvironment.list, { reportFailure: false });

  useAtomMount(deviceBootstrapProbeAtom(props.environmentId));

  const [localBootstrap, setLocalBootstrap] = useState<DeviceBootstrapState | null>(null);
  const [manualInspecting, setManualInspecting] = useState(false);
  const [sdkRootInput, setSdkRootInput] = useState("");
  const [sdkRootTouched, setSdkRootTouched] = useState(false);
  const [selectedVariantOverride, setSelectedVariantOverride] = useState<DeviceImageVariant | null>(
    null,
  );
  const [userExpandedOverride, setUserExpandedOverride] = useState<boolean | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);

  const bootstrap = props.state.bootstrap ?? localBootstrap;
  const isRunning = bootstrap?.running === true;
  const isServerInspecting = bootstrap?.inspecting === true;
  const inspecting =
    manualInspecting || isServerInspecting || (bootstrap === null && commandError === null);

  const activeVariant = resolveActiveVariantFromState(props.state, bootstrap);
  const imageVariant: DeviceImageVariant = selectedVariantOverride ?? activeVariant ?? "root";
  const installedVariants = new Set<DeviceImageVariant>(bootstrap?.installedVariants ?? []);
  const switchingVariant = activeVariant !== null && activeVariant !== imageVariant;

  const effectiveSdkRoot = sdkRootTouched
    ? sdkRootInput
    : sdkRootInput || bootstrap?.sdkRoot || bootstrap?.defaultSdkRoot || "";

  const allReady =
    bootstrap !== null &&
    !isRunning &&
    !isServerInspecting &&
    bootstrap.error === null &&
    bootstrap.steps.length > 0 &&
    bootstrap.steps.every((step) => step.status === "done" || step.status === "skipped");

  const collapsible = props.collapsible === true;
  const expanded =
    !collapsible ||
    isRunning ||
    Boolean(commandError || bootstrap?.error) ||
    (userExpandedOverride !== null ? userExpandedOverride : !allReady || switchingVariant);

  const variantLabel = (variant: DeviceImageVariant): string =>
    variant === "playstore" ? gt("Google Play edition") : gt("Root dev (google_apis)");

  const stepStatusLabel = (status: DeviceBootstrapStepStatus, progressPercent?: number): string => {
    switch (status) {
      case "done":
        return gt("Done");
      case "running":
        if (inspecting && !isRunning) return gt("Checking");
        return progressPercent !== undefined && progressPercent > 0 && progressPercent < 100
          ? gt("{percent}%", { percent: Math.round(progressPercent) })
          : gt("Running");
      case "failed":
        return gt("Failed");
      case "skipped":
        return gt("Skipped");
      default:
        return inspecting && !isRunning ? gt("Pending") : gt("Missing");
    }
  };

  const runInspect = (targetVariant: DeviceImageVariant = imageVariant) => {
    setManualInspecting(true);
    setCommandError(null);
    if (collapsible) setUserExpandedOverride(true);
    void inspectCmd({
      environmentId: props.environmentId,
      input: {
        ...(effectiveSdkRoot.trim() ? { sdkRoot: effectiveSdkRoot.trim() } : {}),
        imageVariant: targetVariant,
      },
    }).then((result) => {
      setManualInspecting(false);
      if (result._tag === "Success") {
        setLocalBootstrap(result.value);
        const suggestedRoot = result.value.sdkRoot ?? result.value.defaultSdkRoot ?? "";
        if (!sdkRootTouched && suggestedRoot) {
          setSdkRootInput(suggestedRoot);
        }
      } else {
        setCommandError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const handleSelectVariant = (nextVariant: DeviceImageVariant) => {
    if (isRunning || nextVariant === imageVariant) return;
    setSelectedVariantOverride(nextVariant);
    runInspect(nextVariant);
  };

  const handleRunBootstrap = () => {
    setCommandError(null);
    if (collapsible) setUserExpandedOverride(true);
    void bootstrapCmd({
      environmentId: props.environmentId,
      input: {
        ...(effectiveSdkRoot.trim() ? { sdkRoot: effectiveSdkRoot.trim() } : {}),
        imageVariant,
        autoCreateAvd: true,
        enableAgentAccess: true,
      },
    }).then((result) => {
      if (result._tag === "Success") {
        setLocalBootstrap(result.value);
        if (!result.value.error) {
          setSelectedVariantOverride(null);
          void listCmd({ environmentId: props.environmentId, input: {} });
          props.onCompleted?.();
        }
      } else {
        setCommandError(formatEnvironmentQueryError(result.cause));
      }
    });
  };

  const progressValue = Math.max(0, Math.min(100, Math.round(bootstrap?.progressPercent ?? 0)));

  const variantCards: ReadonlyArray<{
    readonly id: DeviceImageVariant;
    readonly title: string;
    readonly subtitle: string;
    readonly tag: string;
    readonly Icon: typeof ShieldCheck;
  }> = [
    {
      id: "root",
      title: gt("Root dev (google_apis)"),
      subtitle: gt("Supports adb root, app data access & full AI debugging (recommended)"),
      tag: "google_apis",
      Icon: ShieldCheck,
    },
    {
      id: "playstore",
      title: gt("Google Play edition"),
      subtitle: gt("Includes Google Play Store & Play Services for release testing (non-root)"),
      tag: "google_apis_playstore",
      Icon: Store,
    },
  ];

  const primaryActionLabel = isRunning ? (
    <T>Setting up emulator…</T>
  ) : switchingVariant ? (
    gt("Switch & set up {variant}", { variant: variantLabel(imageVariant) })
  ) : allReady ? (
    <T>Re-verify / repair emulator environment</T>
  ) : (
    <T>One-click emulator setup</T>
  );

  return (
    <div
      data-device-bootstrap-panel="1"
      data-expanded={expanded ? "true" : "false"}
      className={cn(
        "overflow-hidden rounded-xl border border-border/60 bg-card/55 text-left shadow-xs/5 backdrop-blur-sm [[data-pmx-glass='1']_&]:border-white/15 [[data-pmx-glass='1']_&]:bg-card/35",
        props.compact ? "w-full" : "mx-auto w-full max-w-xl",
      )}
    >
      {/* Header bar — clickable to fold/unfold when collapsible */}
      <div
        className={cn(
          "flex items-start justify-between gap-3",
          props.compact ? "px-4 py-3.5 sm:px-5" : "p-5",
          expanded && "border-b border-border/50",
        )}
      >
        {collapsible ? (
          <button
            type="button"
            aria-expanded={expanded}
            data-bootstrap-collapse-trigger="1"
            onClick={() => setUserExpandedOverride(!expanded)}
            className="group flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <ChevronRight
              aria-hidden
              className={cn(
                "mt-2 size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground motion-reduce:transition-none",
                expanded && "rotate-90",
              )}
            />
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
              <Smartphone className="size-4" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-sm font-semibold text-foreground">
                  <T>One-Click Mobile Emulator Setup</T>
                </h3>
                {isRunning ? (
                  <Badge>{gt("Setting up {percent}%", { percent: progressValue })}</Badge>
                ) : inspecting ? (
                  <Badge variant="outline">
                    <Spinner size="xs" />
                    <span>{gt("Checking environment…")}</span>
                  </Badge>
                ) : allReady ? (
                  <Badge variant="secondary">
                    <T>Environment ready</T>
                  </Badge>
                ) : (
                  <Badge variant="outline">
                    <T>Setup required</T>
                  </Badge>
                )}
                {activeVariant ? (
                  <Badge variant="outline">
                    {activeVariant === "playstore" ? (
                      <Store className="size-3" />
                    ) : (
                      <ShieldCheck className="size-3" />
                    )}
                    <span>{gt("Active: {variant}", { variant: variantLabel(activeVariant) })}</span>
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {bootstrap?.summary ??
                  gt(
                    "Automatically installs Android SDK, default virtual device (AVD), ffmpeg (libx264), and AI debugging toolchain without restarting.",
                  )}
              </p>
            </div>
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
              <Smartphone className="size-4" />
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-sm font-semibold text-foreground">
                  <T>One-Click Mobile Emulator Setup</T>
                </h3>
                {isRunning ? (
                  <Badge>{gt("Setting up {percent}%", { percent: progressValue })}</Badge>
                ) : inspecting ? (
                  <Badge variant="outline">
                    <Spinner size="xs" />
                    <span>{gt("Checking environment…")}</span>
                  </Badge>
                ) : allReady ? (
                  <Badge variant="secondary">
                    <T>Environment ready</T>
                  </Badge>
                ) : (
                  <Badge variant="outline">
                    <T>Setup required</T>
                  </Badge>
                )}
                {activeVariant ? (
                  <Badge variant="outline">
                    {activeVariant === "playstore" ? (
                      <Store className="size-3" />
                    ) : (
                      <ShieldCheck className="size-3" />
                    )}
                    <span>{gt("Active: {variant}", { variant: variantLabel(activeVariant) })}</span>
                  </Badge>
                ) : null}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {bootstrap?.summary ??
                  gt(
                    "Automatically installs Android SDK, default virtual device (AVD), ffmpeg (libx264), and AI debugging toolchain without restarting.",
                  )}
              </p>
            </div>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-1 pt-0.5">
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={inspecting || isRunning}
                  aria-label={gt("Re-check local emulator environment")}
                  onClick={() => runInspect(imageVariant)}
                />
              }
            >
              {inspecting ? <Spinner size="xs" /> : <RefreshCw className="size-3.5" />}
            </TooltipTrigger>
            <TooltipPopup>{gt("Re-check local emulator environment")}</TooltipPopup>
          </Tooltip>
        </div>
      </div>

      {/* Collapsible body */}
      {expanded ? (
        <div className={cn("flex flex-col gap-4", props.compact ? "p-4 sm:px-5" : "p-5")}>
          {/* Prominent dual-track image variant selector */}
          <div className="space-y-2" data-bootstrap-variant-selector="1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                {gt("System image edition")}
              </span>
              {activeVariant ? (
                <span className="text-2xs text-muted-foreground">
                  {switchingVariant
                    ? gt("Active: {active} → Switching to {target}", {
                        active: variantLabel(activeVariant),
                        target: variantLabel(imageVariant),
                      })
                    : gt("Currently active: {active}", { active: variantLabel(activeVariant) })}
                </span>
              ) : null}
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {variantCards.map(({ id, title, subtitle, tag, Icon }) => {
                const selected = imageVariant === id;
                const isActive = activeVariant === id;
                const isInstalled = installedVariants.has(id);
                return (
                  <button
                    key={id}
                    type="button"
                    disabled={isRunning}
                    aria-pressed={selected}
                    data-variant-option={id}
                    data-selected={selected ? "true" : "false"}
                    onClick={() => handleSelectVariant(id)}
                    className={cn(
                      "group relative flex cursor-pointer flex-col gap-2 overflow-hidden rounded-xl border p-3 text-left transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60",
                      selected
                        ? "border-primary/75 bg-primary/10 shadow-xs ring-1 ring-primary/30 [[data-pmx-glass='1']_&]:border-primary/80 [[data-pmx-glass='1']_&]:bg-primary/16"
                        : "border-border/65 bg-background/45 hover:border-border hover:bg-muted/35 [[data-pmx-glass='1']_&]:border-white/15 [[data-pmx-glass='1']_&]:bg-card/25 [[data-pmx-glass='1']_&]:hover:bg-card/45",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={cn(
                            "grid size-7 shrink-0 place-items-center rounded-lg border transition-colors",
                            selected
                              ? "border-primary/40 bg-primary/15 text-primary"
                              : "border-border/60 bg-muted/50 text-muted-foreground group-hover:text-foreground",
                          )}
                        >
                          <Icon className="size-3.5" />
                        </span>
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-foreground">
                            {title}
                          </div>
                          <div className="truncate font-mono text-3xs text-muted-foreground">
                            {tag}
                          </div>
                        </div>
                      </div>
                      <span
                        aria-hidden
                        className={cn(
                          "mt-0.5 grid size-4.5 shrink-0 place-items-center rounded-full border transition-colors",
                          selected
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border/80 bg-transparent text-transparent",
                        )}
                      >
                        <Check className="size-3" strokeWidth={2.5} />
                      </span>
                    </div>
                    <p className="text-2xs leading-relaxed text-muted-foreground">{subtitle}</p>
                    <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-0.5">
                      {isActive ? (
                        <Badge variant="secondary" size="sm">
                          {gt("Active")}
                        </Badge>
                      ) : isInstalled ? (
                        <Badge variant="outline" size="sm">
                          {gt("Image installed")}
                        </Badge>
                      ) : (
                        <Badge variant="outline" size="sm">
                          {gt("Needs download")}
                        </Badge>
                      )}
                      {selected && !isActive ? <Badge size="sm">{gt("Selected")}</Badge> : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Editable Android SDK install directory */}
          <div className="space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <FolderOpen className="size-3.5 text-muted-foreground" />
              <span>
                <T>Android SDK install / reuse path</T>
              </span>
            </label>
            <Input
              size="sm"
              font="mono"
              disabled={isRunning}
              value={effectiveSdkRoot}
              placeholder={gt("Default %LOCALAPPDATA%\\Android\\Sdk or custom path")}
              onChange={(event) => {
                setSdkRootTouched(true);
                setSdkRootInput(event.target.value);
              }}
            />
            <p className="text-2xs text-muted-foreground">
              {gt(
                "Existing SDKs are automatically reused and only missing components are installed. Custom paths are supported on first setup and applied immediately without restarting.",
              )}
            </p>
          </div>

          {/* Progress & step list */}
          {bootstrap && bootstrap.steps.length > 0 ? (
            <div className="space-y-2.5 overflow-hidden rounded-lg border border-border/50 bg-background/50 p-3 [[data-pmx-glass='1']_&]:border-white/12 [[data-pmx-glass='1']_&]:bg-card/25">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                  {isRunning || inspecting ? <Spinner size="xs" /> : null}
                  <span className="truncate">
                    {isRunning
                      ? (bootstrap.currentStep ?? gt("Environment check & setup progress"))
                      : inspecting
                        ? gt("Verifying emulator environment…")
                        : gt("Environment check & setup progress")}
                  </span>
                </span>
                <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
                  {progressValue}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out motion-reduce:transition-none"
                  style={{ width: `${Math.max(progressValue > 0 ? 4 : 0, progressValue)}%` }}
                />
              </div>
              <div className="space-y-1.5 pt-1">
                {bootstrap.steps.map((step) => (
                  <div key={step.id} className="flex items-start justify-between gap-2 text-xs">
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <span className="mt-0.5">
                        <StepIcon status={step.status} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="font-medium text-foreground">{step.label}</div>
                        {step.detail ? (
                          <div className="break-words text-2xs text-muted-foreground">
                            {step.detail}
                          </div>
                        ) : null}
                        {step.status === "running" &&
                        step.progressPercent !== undefined &&
                        step.progressPercent > 0 &&
                        step.progressPercent < 100 ? (
                          <div className="mt-1 h-1 w-full max-w-64 overflow-hidden rounded-full bg-muted/80">
                            <div
                              className="h-full rounded-full bg-primary/80 transition-[width] duration-200 motion-reduce:transition-none"
                              style={{
                                width: `${Math.max(3, Math.min(100, step.progressPercent))}%`,
                              }}
                            />
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <Badge variant={stepStatusVariant(step.status)}>
                      {stepStatusLabel(step.status, step.progressPercent)}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          ) : inspecting ? (
            <div className="flex items-center gap-2 rounded-md border border-border/50 px-3 py-2 text-xs text-muted-foreground">
              <Spinner size="xs" />
              <span>
                <T>Probing local Android SDK, ffmpeg, and device debugging toolchain…</T>
              </span>
            </div>
          ) : null}

          {commandError || bootstrap?.error ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                {commandError ?? bootstrap?.error}
              </span>
            </div>
          ) : null}

          {/* Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={isRunning} onClick={handleRunBootstrap}>
              {isRunning ? (
                <>
                  <Spinner size="xs" />
                  <span>{primaryActionLabel}</span>
                </>
              ) : allReady && !switchingVariant ? (
                <>
                  <RefreshCw className="size-3.5" />
                  <span>{primaryActionLabel}</span>
                </>
              ) : (
                <>
                  <Download className="size-3.5" />
                  <span>{primaryActionLabel}</span>
                </>
              )}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
