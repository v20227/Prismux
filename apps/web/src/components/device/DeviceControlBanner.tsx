import type {
  DeviceControlOwner,
  DeviceControlState,
  DeviceSessionActivity,
} from "@prismux/core-contracts";
import { Hand, RotateCcw } from "lucide-react";
import { useGT } from "gt-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

export function resolveDeviceControlOwner(
  controlState: DeviceControlState | undefined,
  sessionActivity: DeviceSessionActivity | undefined,
): DeviceControlOwner {
  if (controlState) return controlState.owner;
  if (sessionActivity?.owner) return sessionActivity.owner;
  if (sessionActivity?.controlMode === "user") return "human";
  if (sessionActivity?.aiActive) return "agent";
  return "unclaimed";
}

function EgoControlSpinner() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="pmx-ego-spinner-svg size-3.5 shrink-0 text-primary"
      fill="none"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2.2" />
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeWidth="2.2"
        className="pmx-ego-spinner-arc"
      />
    </svg>
  );
}

/**
 * Ego-Lite inspired elevated frosted floating control pill rendered cleanly INSIDE
 * the controlled device screen or browser viewport — high contrast over dark & light pages.
 */
export function DeviceControlBanner(props: {
  readonly owner?: DeviceControlOwner | undefined;
  readonly agentName?: string | undefined;
  readonly lastAction?: string | undefined;
  readonly controlState?: DeviceControlState | undefined;
  readonly sessionActivity?: DeviceSessionActivity | undefined;
  readonly canToggle: boolean;
  readonly pending: boolean;
  readonly compact?: boolean;
  readonly nudged?: boolean | undefined;
  readonly onTakeOver: () => void;
  readonly onReturnToAgent: () => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const owner = props.owner ?? resolveDeviceControlOwner(props.controlState, props.sessionActivity);
  if (owner === "unclaimed") return null;

  const isHuman = owner === "human";
  const agentName =
    props.agentName ??
    props.controlState?.controllerAgentName ??
    props.sessionActivity?.controllerAgentName;
  const lastAction =
    props.lastAction ?? props.controlState?.lastAction ?? props.sessionActivity?.lastAction;
  const statusText = isHuman
    ? gt("Human control")
    : lastAction
      ? agentName
        ? `${agentName} · ${lastAction}`
        : lastAction
      : agentName
        ? gt("{agent} is controlling", { agent: agentName })
        : gt("Agent controlling");

  return (
    <div
      data-device-control-banner={owner}
      data-device-ego-control-pill="1"
      className={cn(
        "pmx-ego-control-pill flex max-w-full min-w-0 items-center gap-2 rounded-full transition-all",
        props.compact ? "px-2.5 py-1 text-2xs" : "px-3 py-1.5 text-xs",
        props.nudged && "pmx-ego-pill-nudge",
        props.className,
      )}
    >
      {isHuman ? <Hand className="size-3.5 shrink-0 opacity-80" /> : <EgoControlSpinner />}
      <span
        className={cn(
          "min-w-0 flex-1 truncate font-medium select-none",
          !isHuman && "pmx-ego-shimmer-text",
        )}
      >
        {statusText}
      </span>
      {props.canToggle ? (
        <Button
          size="micro"
          variant={isHuman ? "default" : "secondary"}
          className="shrink-0"
          disabled={props.pending}
          onClick={isHuman ? props.onReturnToAgent : props.onTakeOver}
        >
          {isHuman ? (
            <>
              <RotateCcw className="size-2.5" />
              <span>{gt("Return to agent")}</span>
            </>
          ) : (
            <>
              <Hand className="size-2.5" />
              <span>{gt("Take over")}</span>
            </>
          )}
        </Button>
      ) : null}
    </div>
  );
}
