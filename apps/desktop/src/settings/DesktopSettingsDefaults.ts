import type { DesktopServerExposureMode, DesktopUpdateChannel } from "@prismux/core-contracts";
import { desktopUpdateChannelOf } from "@prismux/core-shared/cliRelease";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  DEFAULT_LINUX_PASSWORD_STORE,
  type LinuxPasswordStorePreference,
} from "../linuxSecretStorage.ts";

export interface DesktopSettings {
  readonly localEnvironmentEnabled: boolean;
  readonly linuxPasswordStore: LinuxPasswordStorePreference;
  readonly mainWindowBounds: DesktopWindowBounds | null;
  readonly mainWindowMaximized: boolean;
  readonly serverExposureMode: DesktopServerExposureMode;
  readonly tailscaleServeEnabled: boolean;
  readonly tailscaleServePort: number;
  readonly updateChannel: DesktopUpdateChannel;
  readonly updateChannelConfiguredByUser: boolean;
  readonly wslBackendEnabled: boolean;
  readonly wslDistro: string | null;
  // Requires restart because the pool chooses its primary spec at layer initialization.
  readonly wslOnly: boolean;
}

export interface DesktopSettingsChange {
  readonly settings: DesktopSettings;
  readonly changed: boolean;
}

export const DEFAULT_TAILSCALE_SERVE_PORT = 443;

// Fits half and third tiles of common scaled displays (down to 480x432 DIP) on
// Wayland, where Electron's client-side frame adds 32x42 DIP to the enforced
// minimum. The web layout already handles phone widths.
export const MIN_MAIN_WINDOW_SIZE = {
  width: 400,
  height: 360,
} as const;

export const DesktopWindowBoundsSchema = Schema.Struct({
  x: Schema.Int,
  y: Schema.Int,
  width: Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_MAIN_WINDOW_SIZE.width)),
  height: Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_MAIN_WINDOW_SIZE.height)),
});
export type DesktopWindowBounds = typeof DesktopWindowBoundsSchema.Type;

export const DEFAULT_MAIN_WINDOW_SIZE = {
  width: 1440,
  height: 900,
} as const;

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  localEnvironmentEnabled: true,
  linuxPasswordStore: DEFAULT_LINUX_PASSWORD_STORE,
  mainWindowBounds: null,
  mainWindowMaximized: false,
  serverExposureMode: "local-only",
  tailscaleServeEnabled: false,
  tailscaleServePort: DEFAULT_TAILSCALE_SERVE_PORT,
  updateChannel: "latest",
  updateChannelConfiguredByUser: false,
  wslBackendEnabled: false,
  wslDistro: null,
  wslOnly: false,
};

const decodeDesktopWindowBounds = Schema.decodeUnknownOption(DesktopWindowBoundsSchema);

export function resolveDefaultDesktopSettings(appVersion: string): DesktopSettings {
  return {
    ...DEFAULT_DESKTOP_SETTINGS,
    updateChannel: desktopUpdateChannelOf(appVersion),
  };
}

export function normalizeMainWindowBounds(value: unknown): DesktopWindowBounds | null {
  return Option.getOrNull(decodeDesktopWindowBounds(value));
}
