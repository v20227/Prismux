import { InlineAppearanceStudio, InlineExtensionsStudio } from "@prismux/appearance";
import { WallpaperQuickPanel } from "@prismux/wallpaper";
import { useNavigate } from "@tanstack/react-router";
import { memo, useMemo } from "react";

import {
  PRTS_NEURON_ICON_DATA_URL,
  PRTS_NEURON_STATIC_DATA_URL,
} from "../components/chat/prtsNeuronIcon";
import { usePrismuxRuntime } from "./PrismuxRuntimeProvider";
import { createEngineAwareWallpaperHost } from "./PrismuxWallpaperBridge";
import { useSeasonalAtmosphereLiveBridge } from "./seasonal/useSeasonalAtmosphereLiveBridge";
import { ComposerMascotSettingsCard } from "./settings/ComposerMascotSettingsCard";

/**
 * Compact right-sidebar Extensions view mounted inside WallpaperQuickPanel's "拓展" tab.
 * Strictly scopes to the 3 live visual extensions: Seasonal Atmosphere, Composer Pixel Pet,
 * and Thinking GIF (intentionally omitting ReasoningSliderCard which belongs in full settings).
 */
export const PrismuxInlineExtensionsStudio = memo(function PrismuxInlineExtensionsStudio() {
  const navigate = useNavigate();
  const { appearance, setAppearance, thinkingGifUrls, uploadThinkingGif, resetThinkingGif } =
    usePrismuxRuntime();
  const seasonalLiveBridge = useSeasonalAtmosphereLiveBridge();

  const handleOpenPluginCenter = () => {
    void navigate({ to: "/settings/plugins" });
  };

  return (
    <InlineExtensionsStudio
      config={appearance}
      onChange={setAppearance}
      seasonalLiveBridge={seasonalLiveBridge}
      mascotSlot={
        <ComposerMascotSettingsCard compact onOpenPluginCenter={handleOpenPluginCenter} />
      }
      thinkingGifUrls={thinkingGifUrls}
      defaultThinkingIconSrc={PRTS_NEURON_ICON_DATA_URL}
      defaultThinkingStaticSrc={PRTS_NEURON_STATIC_DATA_URL}
      onUploadThinkingGif={uploadThinkingGif}
      onResetThinkingGif={resetThinkingGif}
    />
  );
});

/**
 * Native right-panel `"wallpaper"` surface mounting @prismux/wallpaper's QuickPanel + InlineAppearanceStudio + Extensions.
 * Split from `PrismuxWallpaperBridge.tsx` so cold boot does not pull settings cards into `main`.
 */
export const PrismuxWallpaperQuickPanel = memo(function PrismuxWallpaperQuickPanel() {
  const { appearance, setAppearance, setThemeMode, daemon, wallpaperStore, wallpaperHost } =
    usePrismuxRuntime();

  // oxlint-disable-next-line prismux/no-manual-memo -- preserves stable WallpaperHostAdapter identity for downstream @prismux/wallpaper effects across renders
  const engineAwareHost = useMemo(
    () => createEngineAwareWallpaperHost(wallpaperHost, daemon, wallpaperStore),
    [wallpaperHost, daemon, wallpaperStore],
  );

  const renderInlineAppearance = () => (
    <InlineAppearanceStudio
      config={appearance}
      onChange={setAppearance}
      onThemeModeChange={setThemeMode}
    />
  );

  const renderInlineExtensions = () => <PrismuxInlineExtensionsStudio />;

  return (
    <div
      data-pmx-right-sidebar=""
      className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden"
    >
      <WallpaperQuickPanel
        store={wallpaperStore}
        adapter={engineAwareHost}
        renderInlineAppearance={renderInlineAppearance}
        renderInlineExtensions={renderInlineExtensions}
        dock="official"
        className="min-h-0 flex-1"
      />
    </div>
  );
});
