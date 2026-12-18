import type {
  DeviceControlOwner,
  DeviceControlState,
  DeviceSessionActivity,
} from "@prismux/core-contracts";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DeviceControlBanner } from "./device/DeviceControlBanner";

/**
 * Screen-bound Ego-Lite control overlay shared by mobile emulator screens and browser viewports.
 * Clips the aura inside the screen and blocks direct clicks until 「Take over」 is explicitly clicked.
 */
export function AgentControlOverlay(props: {
  readonly owner: DeviceControlOwner;
  readonly agentName?: string | undefined;
  readonly lastAction?: string | undefined;
  readonly controlState?: DeviceControlState | undefined;
  readonly sessionActivity?: DeviceSessionActivity | undefined;
  readonly canToggle: boolean;
  readonly pending?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly onTakeOver: () => void;
  readonly onReturnToAgent: () => void;
  readonly style?: CSSProperties | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
}) {
  const [nudged, setNudged] = useState(false);
  const nudgeTimerRef = useRef<number | null>(null);

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- clears the pending pill nudge timeout when the overlay unmounts
  useEffect(() => {
    return () => {
      if (nudgeTimerRef.current !== null) {
        window.clearTimeout(nudgeTimerRef.current);
      }
    };
  }, []);

  const isAgent = props.owner === "agent";
  const showPill = props.owner !== "unclaimed";

  if (!showPill && !props.children) return null;

  const blockInteraction = (event: { preventDefault: () => void; stopPropagation: () => void }) => {
    event.preventDefault();
    event.stopPropagation();
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
    }
    setNudged(true);
    nudgeTimerRef.current = window.setTimeout(() => {
      nudgeTimerRef.current = null;
      setNudged(false);
    }, 480);
  };

  return (
    <div
      data-agent-control-overlay={props.owner}
      className={cn("pointer-events-none absolute overflow-hidden", props.className)}
      style={props.style}
    >
      {props.children}
      {isAgent ? (
        <>
          <div
            aria-hidden="true"
            data-device-ego-control-aura="1"
            className="pmx-ego-control-aura z-10"
          />
          <div
            data-agent-control-lock-shield="1"
            role="presentation"
            className="pointer-events-auto absolute inset-0 z-20 cursor-not-allowed"
            onPointerDown={blockInteraction}
            onMouseDown={blockInteraction}
            onClick={blockInteraction}
            onDoubleClick={blockInteraction}
            onWheel={blockInteraction}
            onContextMenu={blockInteraction}
          />
        </>
      ) : null}
      {showPill ? (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex justify-center">
          <DeviceControlBanner
            owner={props.owner}
            agentName={props.agentName}
            lastAction={props.lastAction}
            controlState={props.controlState}
            sessionActivity={props.sessionActivity}
            canToggle={props.canToggle}
            pending={props.pending === true}
            compact={props.compact === true}
            nudged={nudged}
            className="pointer-events-auto"
            onTakeOver={props.onTakeOver}
            onReturnToAgent={props.onReturnToAgent}
          />
        </div>
      ) : null}
    </div>
  );
}
