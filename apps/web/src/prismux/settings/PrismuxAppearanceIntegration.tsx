import { memo, useCallback, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, ImageIcon } from "lucide-react";
import {
  BootSplashCard,
  FloatingColorPopover,
  LiquidGlassCard,
  ReasoningSliderCard,
  SeasonalAtmosphereCard,
  SidebarCornersCard,
  ThemeHeroCard,
  ThemePaletteCard,
  ThemeSnapshotActions,
  ThinkingIndicatorCard,
  TypographyCard,
  type ActiveColorPickerSlot,
  type AppearanceConfig,
  type ColorPickerOpenRequest,
} from "@prismux/appearance";
import { useWallpaperStore } from "@prismux/wallpaper";

import {
  PRTS_NEURON_ICON_DATA_URL,
  PRTS_NEURON_STATIC_DATA_URL,
} from "../../components/chat/prtsNeuronIcon";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { toastManager } from "../../components/ui/toast";
import {
  SettingsSegmentedTabs,
  type SettingsSegmentedTabItem,
} from "../../components/settings/SettingsSegmentedTabs";
import { TypographySection } from "../../components/settings/TypographySettings";
import { showPrismuxBootSplashPreview } from "../PrismuxBootSplash";
import { usePrismuxRuntime } from "../PrismuxRuntimeProvider";
import { useSeasonalAtmosphereLiveBridge } from "../seasonal/useSeasonalAtmosphereLiveBridge";
import { ComposerMascotSettingsCard } from "./ComposerMascotSettingsCard";

function isSamePickerSlot(a: ActiveColorPickerSlot | null, b: ActiveColorPickerSlot): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "typography" && b.kind === "typography") {
    return a.polarity === b.polarity && a.role === b.role;
  }
  if (a.kind === "uiColor" && b.kind === "uiColor") {
    return a.key === b.key;
  }
  if (a.kind === "surfaceColor" && b.kind === "surfaceColor") {
    return a.surfaceId === b.surfaceId;
  }
  return true;
}

export const APPEARANCE_TAB_IDS = {
  theme: "theme",
  glass: "glass",
  typography: "typography",
  extensions: "extensions",
} as const;

export const APPEARANCE_TAB_HASH_ANCHORS = {
  theme: [
    "prismux-appearance",
    "color-scheme",
    "theme",
    "boot-splash",
    "panel-animations",
  ] as const,
  glass: ["liquid-glass", "glass-zones", "sidebar-corners"] as const,
  typography: [
    "typography",
    "typography-colors",
    "interface-font",
    "prompt-font",
    "code-font",
    "terminal-font",
    "separate-fonts",
    "font-smoothing",
    "word-wrap",
  ] as const,
  extensions: [
    "appearance-extensions",
    "seasonal-atmosphere",
    "composer-mascot",
    "thinking-indicator",
    "reasoning-slider",
  ] as const,
} as const;

const MemoizedThemeHeroCard = memo(ThemeHeroCard);
const MemoizedThemePaletteCard = memo(ThemePaletteCard);
const MemoizedThinkingIndicatorCard = memo(ThinkingIndicatorCard);
const MemoizedReasoningSliderCard = memo(ReasoningSliderCard);
const MemoizedSeasonalAtmosphereCard = memo(SeasonalAtmosphereCard);
const MemoizedComposerMascotSettingsCard = memo(ComposerMascotSettingsCard);
const MemoizedBootSplashCard = memo(BootSplashCard);

const WallpaperStatusStrip = memo(function WallpaperStatusStrip() {
  const gt = useGT();
  const navigate = useNavigate();
  const { wallpaperStore } = usePrismuxRuntime();
  const wallpaperSnap = useWallpaperStore(wallpaperStore);
  const selectedId = wallpaperSnap.settings.selectedId;
  const activeWallpaper = selectedId
    ? (wallpaperSnap.wallpapers.find((item) => item.id === selectedId) ?? null)
    : null;

  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate text-foreground">
          {activeWallpaper
            ? gt("Current wallpaper: {title}", { title: activeWallpaper.title })
            : gt("No wallpaper active (default stage)")}
        </span>
        {activeWallpaper ? (
          <Badge variant={wallpaperSnap.settings.playing ? "success" : "secondary"}>
            {wallpaperSnap.settings.playing ? gt("Rendering") : gt("Paused")}
          </Badge>
        ) : null}
      </div>
      <Button
        size="xs"
        variant="outline"
        onClick={() => void navigate({ to: "/settings/wallpaper" })}
      >
        <T>Wallpaper engine</T>
        <ChevronRightIcon className="size-3.5" />
      </Button>
    </div>
  );
});

/** 4-tab Prismux appearance settings hub (`theme`, `glass`, `typography`, `extensions`). */
export function PrismuxAppearanceIntegration({
  themeAdvancedSlot,
}: {
  readonly themeAdvancedSlot?: ReactNode;
} = {}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { appearance, setAppearance, thinkingGifUrls, uploadThinkingGif, resetThinkingGif } =
    usePrismuxRuntime();
  const seasonalLiveBridge = useSeasonalAtmosphereLiveBridge();
  const [pickerReq, setPickerReq] = useState<ColorPickerOpenRequest | null>(null);

  const handleOpenPluginCenter = useCallback(() => {
    void navigate({ to: "/settings/plugins" });
  }, [navigate]);

  const handleAppearanceChange = useCallback(
    (next: AppearanceConfig) => {
      setAppearance(next);
    },
    [setAppearance],
  );

  const handleOpenColorPicker = useCallback((req: ColorPickerOpenRequest) => {
    setPickerReq((prev) => (prev && isSamePickerSlot(prev.slot, req.slot) ? null : req));
  }, []);

  const applySlotColor = (slot: ActiveColorPickerSlot, hex: string) => {
    setAppearance((prev) => {
      switch (slot.kind) {
        case "accent":
          return { ...prev, accentMode: "custom", accent: hex };
        case "glassColor":
          return { ...prev, glassColor: hex || "#ffffff" };
        case "glassDarkColor":
          return { ...prev, glassDarkColor: hex || "#000000" };
        case "surfaceColor": {
          const prevSurface = prev.perSurfaceOverrides[slot.surfaceId];
          return {
            ...prev,
            perSurfaceOverrides: {
              ...prev.perSurfaceOverrides,
              [slot.surfaceId]: {
                ...prevSurface,
                mode: "custom",
                color: hex,
              },
            },
          };
        }
        case "caretColor":
          return { ...prev, caretColor: hex };
        case "typography":
          return {
            ...prev,
            typography: {
              ...prev.typography,
              [slot.polarity]: {
                ...prev.typography[slot.polarity],
                [slot.role]: hex,
              },
            },
          };
        case "uiColor":
          return {
            ...prev,
            uiColorCustom: {
              ...prev.uiColorCustom,
              enabled: true,
              [slot.key]: hex,
            },
          };
      }
    });
  };

  const activeColorValue = (() => {
    if (!pickerReq) return "";
    const slot = pickerReq.slot;
    switch (slot.kind) {
      case "accent":
        return appearance.accentMode === "custom" ? appearance.accent : "#0078d4";
      case "glassColor":
        return appearance.glassColor;
      case "glassDarkColor":
        return appearance.glassDarkColor;
      case "surfaceColor":
        return appearance.perSurfaceOverrides[slot.surfaceId]?.color ?? "";
      case "caretColor":
        return appearance.caretColor;
      case "typography":
        return appearance.typography[slot.polarity][slot.role];
      case "uiColor":
        return appearance.uiColorCustom[slot.key];
    }
  })();

  const handleClearAppearanceFontOverride = (kind: "sans" | "code") => {
    setAppearance((prev) => {
      if (kind === "sans" && prev.typography.fontFamily === "") return prev;
      if (kind === "code" && prev.typography.codeFontFamily === "") return prev;
      return {
        ...prev,
        typography: {
          ...prev.typography,
          ...(kind === "sans" ? { fontFamily: "" } : { codeFontFamily: "" }),
        },
      };
    });
  };

  const handlePreviewBootSplash = useCallback((mode?: "minimal" | "cinematic") => {
    showPrismuxBootSplashPreview(mode === "cinematic" ? 5000 : undefined, mode);
  }, []);

  const handleSnapshotFeedback = useCallback(
    (feedback: { readonly tone: "ok" | "error"; readonly message: string }) => {
      toastManager.add({
        type: feedback.tone === "error" ? "error" : "success",
        title: feedback.message,
      });
    },
    [],
  );

  const tabs: ReadonlyArray<SettingsSegmentedTabItem> = [
    {
      id: APPEARANCE_TAB_IDS.theme,
      label: gt("Theme & motion"),
      hashAnchors: APPEARANCE_TAB_HASH_ANCHORS.theme,
      content: (
        <div id="prismux-appearance" className="flex flex-col gap-5">
          <MemoizedThemeHeroCard config={appearance} onChange={handleAppearanceChange}>
            <WallpaperStatusStrip />
          </MemoizedThemeHeroCard>

          <MemoizedThemePaletteCard
            config={appearance}
            onChange={handleAppearanceChange}
            activeSlot={pickerReq?.slot ?? null}
            onOpenColorPicker={handleOpenColorPicker}
          />

          <div id="boot-splash">
            <MemoizedBootSplashCard
              config={appearance}
              onChange={handleAppearanceChange}
              onPreviewBootSplash={handlePreviewBootSplash}
            />
          </div>

          {themeAdvancedSlot}
        </div>
      ),
    },
    {
      id: APPEARANCE_TAB_IDS.glass,
      label: gt("Glass & corners"),
      hashAnchors: APPEARANCE_TAB_HASH_ANCHORS.glass,
      content: (
        <div id="liquid-glass" className="flex flex-col gap-5">
          <LiquidGlassCard
            config={appearance}
            onChange={handleAppearanceChange}
            activeSlot={pickerReq?.slot ?? null}
            onOpenColorPicker={handleOpenColorPicker}
            alwaysShow
            showAccentRow={false}
            showThemeBase={false}
          />

          <div id="sidebar-corners">
            <SidebarCornersCard config={appearance} onChange={handleAppearanceChange} />
          </div>
        </div>
      ),
    },
    {
      id: APPEARANCE_TAB_IDS.typography,
      label: gt("Fonts & typography"),
      hashAnchors: APPEARANCE_TAB_HASH_ANCHORS.typography,
      content: (
        <div className="flex flex-col gap-5">
          <div id="typography-colors">
            <TypographyCard
              config={appearance}
              onChange={handleAppearanceChange}
              activeSlot={pickerReq?.slot ?? null}
              onOpenColorPicker={handleOpenColorPicker}
              showFontFamilySelectors={false}
              showUiColorsAndCaret={false}
            />
          </div>

          <TypographySection onClearAppearanceFontOverride={handleClearAppearanceFontOverride} />
        </div>
      ),
    },
    {
      id: APPEARANCE_TAB_IDS.extensions,
      label: gt("Extensions", { $context: "appearance settings tab" }),
      hashAnchors: APPEARANCE_TAB_HASH_ANCHORS.extensions,
      content: (
        <div
          id="appearance-extensions"
          data-pmx-appearance-extensions="1"
          className="flex flex-col gap-5"
        >
          <div id="seasonal-atmosphere">
            <MemoizedSeasonalAtmosphereCard
              config={appearance}
              onChange={handleAppearanceChange}
              liveBridge={seasonalLiveBridge}
            />
          </div>

          <MemoizedComposerMascotSettingsCard
            id="composer-mascot"
            onOpenPluginCenter={handleOpenPluginCenter}
          />

          <div id="thinking-indicator">
            <MemoizedThinkingIndicatorCard
              config={appearance}
              onChange={handleAppearanceChange}
              thinkingGifUrls={thinkingGifUrls}
              defaultThinkingIconSrc={PRTS_NEURON_ICON_DATA_URL}
              defaultThinkingStaticSrc={PRTS_NEURON_STATIC_DATA_URL}
              onUploadThinkingGif={uploadThinkingGif}
              onResetThinkingGif={resetThinkingGif}
            />
          </div>

          <div id="reasoning-slider">
            <MemoizedReasoningSliderCard config={appearance} onChange={handleAppearanceChange} />
          </div>
        </div>
      ),
    },
  ];

  const colorPopoverPortalContainer =
    pickerReq?.anchorEl?.closest<HTMLElement>('[data-slot="dialog-popup"]') ?? null;

  return (
    <>
      <SettingsSegmentedTabs
        tabs={tabs}
        defaultTabId={APPEARANCE_TAB_IDS.theme}
        ariaLabel={gt("Appearance settings sections")}
        trailingAction={
          <ThemeSnapshotActions
            config={appearance}
            onChange={handleAppearanceChange}
            themeName="Prismux Liquid Glass"
            onFeedback={handleSnapshotFeedback}
          />
        }
      />

      <FloatingColorPopover
        open={pickerReq !== null}
        value={activeColorValue}
        fallbackColor={pickerReq?.fallbackColor ?? "#5e9bff"}
        anchorEl={pickerReq?.anchorEl ?? null}
        portalContainer={colorPopoverPortalContainer}
        title={pickerReq?.title ?? gt("Pick color")}
        onChange={(hex) => {
          if (pickerReq) applySlotColor(pickerReq.slot, hex);
        }}
        onClear={() => {
          if (pickerReq) applySlotColor(pickerReq.slot, "");
        }}
        onClose={() => setPickerReq(null)}
      />
    </>
  );
}
