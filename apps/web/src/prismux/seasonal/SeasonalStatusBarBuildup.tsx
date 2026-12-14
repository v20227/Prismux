/**
 * Compact status-bar solar-term & festival micro-badge (0 Token).
 *
 * Clicking triggers the active composer roof prop interaction. Bottom status-bar strip buildup
 * has been removed in favor of the HiDPI composer-frame buildup; `SeasonalStatusBarBuildup` is
 * retained only as a harmless no-op export for backward compatibility.
 */

import { useSyncExternalStore } from "react";
import {
  getSeasonalBridgeState,
  subscribeSeasonalBridge,
  triggerSeasonalPropInteraction,
} from "./seasonalSceneBridge";

export interface SeasonalStatusBarBuildupProps {
  /** Deprecated compatibility prop; bottom status-bar buildup is no longer rendered. */
  readonly contextRatioOverride?: number;
  readonly compactionPulseOverride?: boolean;
}

/** No-op compatibility export: bottom status-bar buildup has been retired. */
export function SeasonalStatusBarBuildup(_props: SeasonalStatusBarBuildupProps): null {
  return null;
}

/**
 * Compact status-bar solar term / festival badge (0 Token).
 * Clicking triggers the active seasonal/festival prop interaction or opens a tiny festive greeting.
 */
export function SeasonalStatusBarBadge() {
  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );
  const { snapshot, contextBuildup } = bridge;
  if (!snapshot.active) return null;

  const ctxHint =
    contextBuildup.contextPercent !== null
      ? ` · ${snapshot.season.accumulationLabelZh} ${Math.round(contextBuildup.contextPercent)}%`
      : "";
  const titleText = `${snapshot.badgeZh}（${snapshot.solarTerm.nameZh}${snapshot.lunarDate ? ` · ${snapshot.lunarDate.labelZh}` : ""}）\n${snapshot.greetingZh}${ctxHint}\n点击触发屋檐互动彩蛋`;

  return (
    <button
      type="button"
      data-testid="status-bar-seasonal-badge"
      data-pmx-seasonal-badge="1"
      // oxlint-disable-next-line prismux/no-native-title-tooltip -- compact status-bar micro-badge retains lightweight multiline hover hint without popover overhead
      title={titleText}
      onClick={() => triggerSeasonalPropInteraction({ actor: "user", action: "status-bar-tap" })}
      className="inline-flex h-4 cursor-pointer items-center gap-1 rounded-sm px-1.5 text-2xs font-medium text-foreground/85 transition-colors hover:bg-accent/70 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full"
        style={{
          backgroundColor: snapshot.accentHex,
          boxShadow: `0 0 6px ${snapshot.accentHex}`,
        }}
      />
      <span className="max-w-[110px] truncate">{snapshot.badgeZh}</span>
    </button>
  );
}
