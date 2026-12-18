import type { ServerSettings, ServerSettingsPatch } from "@prismux/core-contracts";
import { isModelSelectionProviderEnabled } from "@prismux/core-shared/serverSettings";
import * as Struct from "effect/Struct";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";

const SHARED_SERVER_SETTING_KEYS = [
  "continueThreadsAfterServerUpdate",
  "sidebarAutoSettleAfterDays",
  "sidebarAutoArchiveSettledAfterDays",
  "sidebarAutoSettleOnMerge",
  "autoResumeLimitedThreads",
  "newWorktreesStartFromOrigin",
  "sourceControlWritingStyle",
  "textGenerationModelSelection",
] as const satisfies ReadonlyArray<keyof ServerSettings & keyof ServerSettingsPatch>;

const SHARED_KEY_SET = new Set<string>(SHARED_SERVER_SETTING_KEYS);

export function splitSharedServerPatch(patch: ServerSettingsPatch): {
  sharedPatch: ServerSettingsPatch;
  localPatch: ServerSettingsPatch;
} {
  const sharedPatch: Record<string, unknown> = {};
  const localPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (SHARED_KEY_SET.has(key)) {
      sharedPatch[key] = value;
    } else {
      localPatch[key] = value;
    }
  }
  return {
    sharedPatch: sharedPatch as ServerSettingsPatch,
    localPatch: localPatch as ServerSettingsPatch,
  };
}

export function filterSharedServerPatch(
  patch: ServerSettingsPatch,
  settings?: ServerSettings,
  sourceSettings = settings,
  targetIsSource = false,
): ServerSettingsPatch {
  const selectionPatch = patch.textGenerationModelSelection;
  if (!targetIsSource && selectionPatch !== undefined && selectionPatch !== null) {
    const instanceId =
      selectionPatch.instanceId ?? sourceSettings?.textGenerationModelSelection?.instanceId;
    const targetCurrent = settings?.textGenerationModelSelection;
    const mergedInstanceId = selectionPatch.instanceId ?? targetCurrent?.instanceId;
    const mergedModel = selectionPatch.model ?? targetCurrent?.model;
    const mergedSelection =
      mergedInstanceId !== undefined && mergedModel !== undefined
        ? {
            ...(targetCurrent ?? {}),
            ...selectionPatch,
            instanceId: mergedInstanceId,
            model: mergedModel,
          }
        : null;
    if (
      !settings ||
      (instanceId !== undefined &&
        (sourceSettings?.providerInstances[instanceId]?.driver ?? instanceId) !==
          (settings.providerInstances[instanceId]?.driver ?? instanceId)) ||
      mergedSelection === null ||
      !isModelSelectionProviderEnabled(settings, mergedSelection)
    ) {
      patch = Struct.omit(patch, ["textGenerationModelSelection"]);
    }
  }
  return settings ? patch : Struct.omit(patch, ["continueThreadsAfterServerUpdate"]);
}

export function supportsSharedSettingsSync(environment: {
  readonly connection: { readonly phase: EnvironmentConnectionPhase };
  readonly serverConfig: object | null;
}): boolean {
  return environment.connection.phase === "connected" && environment.serverConfig !== null;
}
