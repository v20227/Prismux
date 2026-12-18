import { ComposerMascotCard, type MascotCardInstallState } from "@prismux/appearance";
import { useEffect, useState, useSyncExternalStore } from "react";

import {
  bumpLocalMascotConfigRevision,
  COMPOSER_MASCOTS_PLUGIN_ID,
  COMPOSER_MASCOT_CONFIG_CHANGED_EVENT,
  DEFAULT_MASCOT_PLUGIN_CONFIG,
  dispatchComposerMascotAction,
  normalizeMascotConfig,
  readLocalOverrideHarnessId,
  resolveMascotBrandId,
  writeLocalOverrideHarnessId,
  type MascotPluginConfig,
} from "../../components/chat/ComposerMascotRoofStage";
import { MASCOT_DEFAULT_POSITION_RATIO } from "../../components/chat/composerMascotFsm";
import {
  resolveMascotDisplayLabel,
  type MascotCatalogEntry,
} from "../../components/chat/composerMascotHarness";
import { AgentBrandLogo } from "../agentBrand";
import { useOptionalPrismuxRuntime } from "../PrismuxRuntimeProvider";
import { getSeasonalBridgeState, subscribeSeasonalBridge } from "../seasonal/seasonalSceneBridge";
import { PRISMUX_PLUGINS_CHANGED_EVENT } from "./plugins/SettingsPluginSidebarFooter";

interface InstalledPluginsResponse {
  readonly plugins?: ReadonlyArray<{
    readonly enabled?: boolean;
    readonly mounted?: boolean;
    readonly manifest?: {
      readonly id?: string;
      readonly version?: string;
    };
  }>;
}

interface MascotPluginManifestResponse {
  readonly ok?: boolean;
  readonly pluginVersion?: string;
  readonly defaultHarnessId?: string;
  readonly mascots?: ReadonlyArray<MascotCatalogEntry>;
  readonly config?: Partial<MascotPluginConfig>;
}

export interface ComposerMascotSettingsCardProps {
  readonly id?: string;
  readonly compact?: boolean;
  readonly onOpenPluginCenter?: () => void;
  readonly className?: string;
}

/**
 * Host daemon adapter connecting `@prismux/appearance`'s `ComposerMascotCard` to the live
 * `composer-mascots` plugin runtime routes, brand logos, seasonal bridge, and roof actions.
 * Returns `null` when the `composer-mascots` plugin is not installed or inactive.
 */
export function ComposerMascotSettingsCard({
  id,
  compact = false,
  onOpenPluginCenter,
  className,
}: ComposerMascotSettingsCardProps) {
  const runtime = useOptionalPrismuxRuntime();
  const daemon = runtime?.daemon ?? null;
  const seasonalBridge = useSyncExternalStore(
    subscribeSeasonalBridge,
    getSeasonalBridgeState,
    getSeasonalBridgeState,
  );

  const [installState, setInstallState] = useState<MascotCardInstallState>("loading");
  const [catalog, setCatalog] = useState<ReadonlyArray<MascotCatalogEntry>>([]);
  const [config, setConfig] = useState<MascotPluginConfig>(() =>
    normalizeMascotConfig(DEFAULT_MASCOT_PLUGIN_CONFIG, readLocalOverrideHarnessId()),
  );

  // oxlint-disable-next-line prismux/no-unreasoned-state-sync -- subscribes to daemon plugin lifecycle & roof-stage config updates
  useEffect(() => {
    if (!daemon) return;

    let disposed = false;

    const refreshState = async () => {
      try {
        const installedRes =
          await daemon.requestJson<InstalledPluginsResponse>("/v1/plugins/installed");
        if (disposed) return;

        const match = (installedRes.plugins ?? []).find(
          (item) => item.manifest?.id === COMPOSER_MASCOTS_PLUGIN_ID,
        );
        if (!match) {
          setInstallState("not-installed");
          setCatalog([]);
          return;
        }
        if (match.enabled !== true || match.mounted !== true) {
          setInstallState("disabled");
          setCatalog([]);
          return;
        }

        const manifestRes = await daemon.requestJson<MascotPluginManifestResponse>(
          `/v1/plugins/runtime/${COMPOSER_MASCOTS_PLUGIN_ID}/manifest`,
        );
        if (disposed) return;

        if (!manifestRes?.ok || !Array.isArray(manifestRes.mascots)) {
          setInstallState("disabled");
          return;
        }

        setCatalog(manifestRes.mascots);
        setConfig(normalizeMascotConfig(manifestRes.config, readLocalOverrideHarnessId()));
        setInstallState("active");
      } catch {
        if (!disposed) {
          setInstallState("offline");
        }
      }
    };

    void refreshState();

    const onPluginsChanged = () => {
      void refreshState();
    };
    const onConfigChanged = (event: Event) => {
      const customEvent = event as CustomEvent<
        { readonly config?: MascotPluginConfig } | undefined
      >;
      if (customEvent.detail?.config) {
        setConfig(normalizeMascotConfig(customEvent.detail.config, readLocalOverrideHarnessId()));
        return;
      }
      void refreshState();
    };

    window.addEventListener(PRISMUX_PLUGINS_CHANGED_EVENT, onPluginsChanged);
    window.addEventListener(COMPOSER_MASCOT_CONFIG_CHANGED_EVENT, onConfigChanged);
    return () => {
      disposed = true;
      window.removeEventListener(PRISMUX_PLUGINS_CHANGED_EVENT, onPluginsChanged);
      window.removeEventListener(COMPOSER_MASCOT_CONFIG_CHANGED_EVENT, onConfigChanged);
    };
  }, [daemon]);

  const effectiveInstallState: MascotCardInstallState = daemon ? installState : "offline";
  if (effectiveInstallState !== "active") {
    return null;
  }

  const handlePatchConfig = (patch: Partial<MascotPluginConfig>) => {
    bumpLocalMascotConfigRevision();
    const nextConfig = normalizeMascotConfig({ ...config, ...patch }, config.overrideHarnessId);
    if (Object.prototype.hasOwnProperty.call(patch, "overrideHarnessId")) {
      writeLocalOverrideHarnessId(nextConfig.overrideHarnessId);
    }
    setConfig(nextConfig);
    window.dispatchEvent(
      new CustomEvent(COMPOSER_MASCOT_CONFIG_CHANGED_EVENT, {
        detail: { config: nextConfig },
      }),
    );
    if (!daemon) return;
    void daemon
      .requestJson(`/v1/plugins/runtime/${COMPOSER_MASCOTS_PLUGIN_ID}/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      })
      .catch(() => undefined);
  };

  const detectedHarnessId = seasonalBridge.activePetHarnessId ?? catalog[0]?.harnessId ?? "claude";
  const detectedHarnessLabel = resolveMascotDisplayLabel(detectedHarnessId, catalog);

  return (
    <ComposerMascotCard
      {...(id ? { id } : {})}
      installState={effectiveInstallState}
      config={config}
      catalog={catalog}
      defaultPositionRatio={MASCOT_DEFAULT_POSITION_RATIO}
      detectedHarnessId={detectedHarnessId}
      detectedHarnessLabel={detectedHarnessLabel}
      renderBrandIcon={(harnessId, size) => (
        <AgentBrandLogo
          provider={resolveMascotBrandId(harnessId)}
          size={size}
          online
          breathing={false}
        />
      )}
      seasonalActive={seasonalBridge.snapshot.active}
      seasonalBadgeLabel={seasonalBridge.snapshot.badgeZh}
      seasonalPropLabel={seasonalBridge.snapshot.propNameZh}
      canPlayWithSeasonalProp={seasonalBridge.registeredProp !== null}
      onPlayWithSeasonalProp={() => dispatchComposerMascotAction("play-prop")}
      onResetPosition={() => {
        dispatchComposerMascotAction("reset-position");
        handlePatchConfig({ positionXRatio: MASCOT_DEFAULT_POSITION_RATIO });
      }}
      onRest={() => dispatchComposerMascotAction("rest")}
      onPatchConfig={handlePatchConfig}
      {...(onOpenPluginCenter ? { onOpenPluginCenter } : {})}
      compact={compact}
      {...(className ? { className } : {})}
    />
  );
}
