import { useEffect, useState, useSyncExternalStore } from "react";
import type { SeasonalAtmosphereLiveBridge } from "@prismux/appearance";

import {
  cycleSeasonalGreeting,
  getSeasonalBridgeState,
  getSeasonalPreviewContextPercent,
  setSeasonalPreviewContextPercent,
  subscribeSeasonalBridge,
  triggerSeasonalPropInteraction,
} from "./seasonalSceneBridge";

/**
 * Shared live bridge hook for `SeasonalAtmosphereCard` across Settings and the right-sidebar Extensions tab.
 * Restores live thread context buildup automatically on unmount.
 */
export function useSeasonalAtmosphereLiveBridge(): SeasonalAtmosphereLiveBridge {
  const bridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );
  const [previewContextPercent, setPreviewContextPercentState] = useState<number | null>(() =>
    getSeasonalPreviewContextPercent(),
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- restores module-level seasonal preview override on unmount
  useEffect(() => {
    return () => {
      if (getSeasonalPreviewContextPercent() !== null) {
        setSeasonalPreviewContextPercent(null);
      }
    };
  }, []);

  const onPreviewContextPercentChange = (percent: number | null) => {
    setPreviewContextPercentState(percent);
    setSeasonalPreviewContextPercent(percent);
  };

  const onRefreshSlogan = () => {
    cycleSeasonalGreeting();
  };

  const onSimulateCompaction = () => {
    const currentPct =
      getSeasonalPreviewContextPercent() ??
      getSeasonalBridgeState().contextBuildup.contextPercent ??
      0;
    if (currentPct < 45) {
      setSeasonalPreviewContextPercent(86);
    }
    setPreviewContextPercentState(16);
    setSeasonalPreviewContextPercent(16, { forceCompactionPulse: true });
  };

  const onTriggerRoofProp = () => {
    triggerSeasonalPropInteraction({ actor: "user", action: "panel-test" });
  };

  return {
    contextPercent: bridge.contextBuildup.contextPercent,
    previewContextPercent,
    onPreviewContextPercentChange,
    onRefreshSlogan,
    onSimulateCompaction,
    onTriggerRoofProp,
  };
}
