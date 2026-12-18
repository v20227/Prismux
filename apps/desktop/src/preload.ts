import type {
  DesktopBridge,
  DesktopPreviewAnnotationVoiceEvent,
  DesktopPreviewFindResultEvent,
  DesktopPreviewOpenLinkEvent,
  DesktopPreviewPointerEvent,
  DesktopPreviewRecordingInputEvent,
  DesktopPreviewTabState,
  DesktopSnapShotEvent,
  PrismuxDaemonInfo,
  PrismuxTrayActionPayload,
  PrismuxWindowOcclusion,
} from "@prismux/core-contracts";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

import * as IpcChannels from "./ipc/channels.ts";
import { mergeLegacyLocalStorage } from "./legacyLocalStorageMerge.ts";

const SNAP_SHOT_EVENT_TYPES = new Set([
  "requested",
  "started",
  "ready",
  "failed",
  "shortcut-changed",
]);
function isSnapShotEvent(value: unknown): value is DesktopSnapShotEvent {
  if (typeof value !== "object" || value === null) return false;
  const { type, id } = value as { type?: unknown; id?: unknown };
  return (
    typeof type === "string" &&
    SNAP_SHOT_EVENT_TYPES.has(type) &&
    (id === undefined || typeof id === "string")
  );
}

const LOCAL_ENVIRONMENT_BOOTSTRAPS_CACHE_TTL_MS = 2_000;
const PRELOAD_BOOTSTRAP_SYNC_CHANNELS = [
  IpcChannels.TAKE_LEGACY_LOCAL_STORAGE_CHANNEL,
  IpcChannels.GET_PRIMARY_PASTE_ENABLED_CHANNEL,
  IpcChannels.GET_APP_BRANDING_CHANNEL,
  IpcChannels.GET_SYSTEM_LOCALE_CHANNEL,
  IpcChannels.GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL,
  IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL,
  IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL,
  IpcChannels.GET_WINDOW_FULLSCREEN_STATE_CHANNEL,
] as const;

// Fetch all 8 preload bootstrap properties in a single synchronous IPC round trip.
let preloadBootstrapPayload: Record<string, unknown> | null = null;
try {
  const rawBootstrap: unknown = ipcRenderer.sendSync(
    IpcChannels.GET_PRELOAD_BOOTSTRAP_SYNC_CHANNEL,
    PRELOAD_BOOTSTRAP_SYNC_CHANNELS,
  );
  if (typeof rawBootstrap === "object" && rawBootstrap !== null) {
    preloadBootstrapPayload = rawBootstrap as Record<string, unknown>;
  }
} catch {}

function readBootstrapSyncChannel(channel: string): unknown {
  if (
    preloadBootstrapPayload !== null &&
    Object.prototype.hasOwnProperty.call(preloadBootstrapPayload, channel)
  ) {
    return preloadBootstrapPayload[channel];
  }
  try {
    return ipcRenderer.sendSync(channel);
  } catch {
    return undefined;
  }
}

// Runs before any app script reads localStorage. See DesktopLegacyLocalStorage.
try {
  const legacyItems: unknown = readBootstrapSyncChannel(
    IpcChannels.TAKE_LEGACY_LOCAL_STORAGE_CHANNEL,
  );
  if (typeof legacyItems === "object" && legacyItems !== null) {
    if (mergeLegacyLocalStorage(window.localStorage, legacyItems as Record<string, string>)) {
      void ipcRenderer.invoke(IpcChannels.COMPLETE_LEGACY_LOCAL_STORAGE_CHANNEL);
    }
  }
} catch {}

// oxlint-disable-next-line prismux/no-global-process-runtime -- Electron exposes the client platform in its sandboxed preload process.
const clientPlatform = process.platform;
const osUsername =
  [process.env?.USERNAME, process.env?.USER, process.env?.LOGNAME]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .find((value) => value.length > 0) ?? null;

if (clientPlatform === "darwin") {
  // Native buttons ignore Chromium zoom; reserve native points even after reload.
  const syncWindowControlInset = () => {
    document.documentElement.style.setProperty(
      "--desktop-window-controls-inset",
      `${90 / webFrame.getZoomFactor()}px`,
    );
  };
  window.addEventListener("DOMContentLoaded", syncWindowControlInset, { once: true });
  window.addEventListener("resize", syncWindowControlInset);
}

const syncHtmlFullscreen = () => {
  const element = document.fullscreenElement;
  // A preview guest's fullscreen surfaces here as its <webview>, which stays inside the window.
  void ipcRenderer.invoke(
    IpcChannels.SYNC_HTML_FULLSCREEN_CHANNEL,
    element !== null && element.tagName !== "WEBVIEW",
  );
};
// A reload or renderer crash never reports the old document's exit, so each document reports its start.
syncHtmlFullscreen();
document.addEventListener("fullscreenchange", syncHtmlFullscreen);

const primaryPasteEnabled =
  readBootstrapSyncChannel(IpcChannels.GET_PRIMARY_PASTE_ENABLED_CHANNEL) !== false;

const cachedAppBranding: ReturnType<DesktopBridge["getAppBranding"]> = (() => {
  const result = readBootstrapSyncChannel(IpcChannels.GET_APP_BRANDING_CHANNEL);
  if (typeof result !== "object" || result === null) {
    return null;
  }
  return result as ReturnType<DesktopBridge["getAppBranding"]>;
})();

const cachedSystemLocale: string | null = (() => {
  const result = readBootstrapSyncChannel(IpcChannels.GET_SYSTEM_LOCALE_CHANNEL);
  return typeof result === "string" ? result : null;
})();

const cachedPreferredSystemLanguages: ReadonlyArray<string> = (() => {
  const result = readBootstrapSyncChannel(IpcChannels.GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL);
  return Array.isArray(result) ? result.filter((tag) => typeof tag === "string") : [];
})();

let cachedLocalEnvironmentEnabled =
  readBootstrapSyncChannel(IpcChannels.GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL) !== false;

let cachedLocalEnvironmentBootstraps: ReturnType<
  DesktopBridge["getLocalEnvironmentBootstraps"]
> | null = (() => {
  const result = readBootstrapSyncChannel(IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
  return Array.isArray(result)
    ? (result as ReturnType<DesktopBridge["getLocalEnvironmentBootstraps"]>)
    : null;
})();
function monotonicNowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : 0;
}

let cachedLocalEnvironmentBootstrapsAt =
  cachedLocalEnvironmentBootstraps !== null ? monotonicNowMs() : 0;

function invalidateLocalEnvironmentBootstrapsCache(): void {
  cachedLocalEnvironmentBootstraps = null;
  cachedLocalEnvironmentBootstrapsAt = 0;
}

ipcRenderer.on(IpcChannels.LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANGED_CHANNEL, () => {
  invalidateLocalEnvironmentBootstrapsCache();
});

let cachedWindowFullscreenState =
  readBootstrapSyncChannel(IpcChannels.GET_WINDOW_FULLSCREEN_STATE_CHANNEL) === true;

ipcRenderer.on(
  IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL,
  (_event: Electron.IpcRendererEvent, fullscreen: unknown) => {
    if (typeof fullscreen === "boolean") {
      cachedWindowFullscreenState = fullscreen;
    }
  },
);

if (!primaryPasteEnabled) {
  // Blink pastes the PRIMARY selection on a middle-click mouseup unless it is default-prevented.
  window.addEventListener(
    "mouseup",
    (event) => {
      if (event.button === 1) event.preventDefault();
    },
    true,
  );
}

function unwrapEnsureSshEnvironmentResult(result: unknown) {
  if (
    typeof result === "object" &&
    result !== null &&
    "type" in result &&
    result.type === IpcChannels.SSH_PASSWORD_PROMPT_CANCELLED_RESULT
  ) {
    const message =
      "message" in result && typeof result.message === "string"
        ? result.message
        : "SSH authentication cancelled.";
    throw new Error(message);
  }
  return result as Awaited<ReturnType<DesktopBridge["ensureSshEnvironment"]>>;
}

contextBridge.exposeInMainWorld("desktopBridge", {
  getAppBranding: () => cachedAppBranding,
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  getClientPlatform: () => clientPlatform,
  osUsername,
  getOsUsername: () => osUsername,
  restartAudioService: () => ipcRenderer.invoke(IpcChannels.RESTART_AUDIO_SERVICE_CHANNEL),
  setNotificationBadge: (badge) =>
    ipcRenderer.invoke(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, badge),
  onNotificationBadgeClear: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.SET_NOTIFICATION_BADGE_CHANNEL, handler);
  },
  onTrackpadScrollBegin: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.TRACKPAD_SCROLL_BEGIN_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.TRACKPAD_SCROLL_BEGIN_CHANNEL, handler);
  },
  onTrackpadScrollEnd: (listener) => {
    const handler = () => listener();
    ipcRenderer.on(IpcChannels.TRACKPAD_SCROLL_END_CHANNEL, handler);
    return () => ipcRenderer.removeListener(IpcChannels.TRACKPAD_SCROLL_END_CHANNEL, handler);
  },
  revealWindow: () => ipcRenderer.invoke(IpcChannels.REVEAL_WINDOW_CHANNEL),
  getPrimaryPasteEnabled: () => primaryPasteEnabled,
  getSystemLocale: () => cachedSystemLocale,
  getPreferredSystemLanguages: () => [...cachedPreferredSystemLanguages],
  getLocalEnvironmentBootstraps: () => {
    if (
      cachedLocalEnvironmentBootstraps !== null &&
      monotonicNowMs() - cachedLocalEnvironmentBootstrapsAt <=
        LOCAL_ENVIRONMENT_BOOTSTRAPS_CACHE_TTL_MS
    ) {
      return cachedLocalEnvironmentBootstraps;
    }
    const result = ipcRenderer.sendSync(IpcChannels.GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL);
    if (!Array.isArray(result)) {
      return [];
    }
    cachedLocalEnvironmentBootstraps = result as ReturnType<
      DesktopBridge["getLocalEnvironmentBootstraps"]
    >;
    cachedLocalEnvironmentBootstrapsAt = monotonicNowMs();
    return cachedLocalEnvironmentBootstraps;
  },
  onLocalEnvironmentBootstrapsChange: (listener) => {
    const wrappedListener = () => {
      invalidateLocalEnvironmentBootstrapsCache();
      listener();
    };
    ipcRenderer.on(IpcChannels.LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANGED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(
        IpcChannels.LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANGED_CHANNEL,
        wrappedListener,
      );
    };
  },
  getLocalEnvironmentBearerToken: () =>
    ipcRenderer.invoke(IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL),
  getLocalEnvironmentEnabled: () => cachedLocalEnvironmentEnabled,
  setLocalEnvironmentEnabled: (enabled) => {
    invalidateLocalEnvironmentBootstrapsCache();
    return ipcRenderer
      .invoke(IpcChannels.SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL, enabled)
      .then((result) => {
        cachedLocalEnvironmentEnabled = Boolean(enabled);
        invalidateLocalEnvironmentBootstrapsCache();
        return result;
      });
  },
  getHostEnvironmentId: () => ipcRenderer.invoke(IpcChannels.GET_HOST_ENVIRONMENT_ID_CHANNEL),
  getClientSettings: () => ipcRenderer.invoke(IpcChannels.GET_CLIENT_SETTINGS_CHANNEL),
  setClientSettings: (settings) =>
    ipcRenderer.invoke(IpcChannels.SET_CLIENT_SETTINGS_CHANNEL, settings),
  requestSnapShotPermissions: (includeAccessibility) =>
    ipcRenderer.invoke(IpcChannels.REQUEST_SNAP_SHOT_PERMISSIONS_CHANNEL, includeAccessibility),
  getSnapShotState: () => ipcRenderer.invoke(IpcChannels.GET_SNAP_SHOT_STATE_CHANNEL),
  setupSnapShot: (action) => ipcRenderer.invoke(IpcChannels.SETUP_SNAP_SHOT_CHANNEL, action),
  previewSnapShotConfig: (request) =>
    ipcRenderer.invoke(IpcChannels.PREVIEW_SNAP_SHOT_CONFIG_CHANNEL, request),
  applySnapShotConfig: (id) => ipcRenderer.invoke(IpcChannels.APPLY_SNAP_SHOT_CONFIG_CHANNEL, id),
  checkSnapShotShortcut: (shortcut) =>
    ipcRenderer.invoke(IpcChannels.CHECK_SNAP_SHOT_SHORTCUT_CHANNEL, shortcut),
  setSnapShotShortcutSuppressed: (suppressed) =>
    ipcRenderer.invoke(IpcChannels.SET_SNAP_SHOT_SHORTCUT_SUPPRESSED_CHANNEL, suppressed),
  listPendingSnapShots: () => ipcRenderer.invoke(IpcChannels.LIST_PENDING_SNAP_SHOTS_CHANNEL),
  readSnapShot: (id) => ipcRenderer.invoke(IpcChannels.READ_SNAP_SHOT_CHANNEL, id),
  setSnapShotAnimationDestination: (destination) =>
    ipcRenderer.invoke(IpcChannels.SET_SNAP_SHOT_ANIMATION_DESTINATION_CHANNEL, destination),
  dismissSnapShotAnimation: (id) =>
    ipcRenderer.invoke(IpcChannels.DISMISS_SNAP_SHOT_ANIMATION_CHANNEL, id),
  acknowledgeSnapShot: (id) => ipcRenderer.invoke(IpcChannels.ACKNOWLEDGE_SNAP_SHOT_CHANNEL, id),
  getConnectionCatalog: () => ipcRenderer.invoke(IpcChannels.GET_CONNECTION_CATALOG_CHANNEL),
  setConnectionCatalog: (catalog) =>
    ipcRenderer.invoke(IpcChannels.SET_CONNECTION_CATALOG_CHANNEL, catalog),
  discoverSshHosts: () => ipcRenderer.invoke(IpcChannels.DISCOVER_SSH_HOSTS_CHANNEL),
  resolveSshHost: (alias) => ipcRenderer.invoke(IpcChannels.RESOLVE_SSH_HOST_CHANNEL, alias),
  ensureSshEnvironment: async (target, options) =>
    unwrapEnsureSshEnvironmentResult(
      await ipcRenderer.invoke(IpcChannels.ENSURE_SSH_ENVIRONMENT_CHANNEL, {
        target,
        ...(options === undefined ? {} : { options }),
      }),
    ),
  disconnectSshEnvironment: (target) =>
    ipcRenderer.invoke(IpcChannels.DISCONNECT_SSH_ENVIRONMENT_CHANNEL, target),
  fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
    ipcRenderer.invoke(IpcChannels.FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL, { httpBaseUrl }),
  bootstrapSshBearerSession: (httpBaseUrl, credential) =>
    ipcRenderer.invoke(IpcChannels.BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL, {
      httpBaseUrl,
      credential,
    }),
  fetchSshSessionState: (httpBaseUrl, bearerToken) =>
    ipcRenderer.invoke(IpcChannels.FETCH_SSH_SESSION_STATE_CHANNEL, { httpBaseUrl, bearerToken }),
  onSshPasswordPrompt: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
      if (typeof request !== "object" || request === null) return;
      listener(request as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IpcChannels.SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SSH_PASSWORD_PROMPT_CHANNEL, wrappedListener);
    };
  },
  onSshPasswordPromptSettled: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, requestId: unknown) => {
      if (typeof requestId !== "string") return;
      listener(requestId);
    };

    ipcRenderer.on(IpcChannels.SSH_PASSWORD_PROMPT_SETTLED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SSH_PASSWORD_PROMPT_SETTLED_CHANNEL, wrappedListener);
    };
  },
  resolveSshPasswordPrompt: (requestId, password) =>
    ipcRenderer.invoke(IpcChannels.RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL, { requestId, password }),
  getServerExposureState: () => ipcRenderer.invoke(IpcChannels.GET_SERVER_EXPOSURE_STATE_CHANNEL),
  setServerExposureMode: (mode) => {
    invalidateLocalEnvironmentBootstrapsCache();
    return ipcRenderer.invoke(IpcChannels.SET_SERVER_EXPOSURE_MODE_CHANNEL, mode);
  },
  setTailscaleServeEnabled: (input) => {
    invalidateLocalEnvironmentBootstrapsCache();
    return ipcRenderer.invoke(IpcChannels.SET_TAILSCALE_SERVE_ENABLED_CHANNEL, input);
  },
  getAdvertisedEndpoints: () => ipcRenderer.invoke(IpcChannels.GET_ADVERTISED_ENDPOINTS_CHANNEL),
  getWslState: () => ipcRenderer.invoke(IpcChannels.GET_WSL_STATE_CHANNEL),
  setWslBackendEnabled: (enabled) => {
    invalidateLocalEnvironmentBootstrapsCache();
    return ipcRenderer.invoke(IpcChannels.SET_WSL_BACKEND_ENABLED_CHANNEL, enabled);
  },
  setWslDistro: (distro) => {
    invalidateLocalEnvironmentBootstrapsCache();
    return ipcRenderer.invoke(IpcChannels.SET_WSL_DISTRO_CHANNEL, distro);
  },
  setWslOnly: (enabled) => {
    invalidateLocalEnvironmentBootstrapsCache();
    return ipcRenderer.invoke(IpcChannels.SET_WSL_ONLY_CHANNEL, enabled);
  },
  onWslStateChange: (listener) => {
    const wrappedListener = () => {
      listener();
    };
    ipcRenderer.on(IpcChannels.WSL_STATE_CHANGED_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.WSL_STATE_CHANGED_CHANNEL, wrappedListener);
    };
  },
  pickFolder: (options) => ipcRenderer.invoke(IpcChannels.PICK_FOLDER_CHANNEL, options),
  toLocalBackendPath: (backendId, path) =>
    ipcRenderer.invoke(IpcChannels.TO_LOCAL_BACKEND_PATH_CHANNEL, { backendId, path }),
  pickProjectFavicon: (initialPath) =>
    ipcRenderer.invoke(IpcChannels.PICK_PROJECT_FAVICON_CHANNEL, initialPath),
  setTheme: (theme) => ipcRenderer.invoke(IpcChannels.SET_THEME_CHANNEL, theme),
  showContextMenu: (items, position, source) =>
    ipcRenderer.invoke(IpcChannels.CONTEXT_MENU_CHANNEL, {
      items,
      ...(position === undefined ? {} : { position }),
      ...(source === undefined ? {} : { source }),
    }),
  receiveProviderAuthCallback: (url: string) =>
    ipcRenderer.invoke(IpcChannels.RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
  cancelProviderAuthCallback: (url: string) =>
    ipcRenderer.invoke(IpcChannels.CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL, url),
  startFileDrag: (input) => ipcRenderer.invoke(IpcChannels.START_FILE_DRAG_CHANNEL, input),
  openExternal: (url: string) => ipcRenderer.invoke(IpcChannels.OPEN_EXTERNAL_CHANNEL, url),
  shell: {
    listFileApplications: (filePath: string) =>
      ipcRenderer.invoke(IpcChannels.SHELL_LIST_FILE_APPLICATIONS_CHANNEL, filePath),
    getDefaultBrowserInfo: (options) =>
      ipcRenderer.invoke(IpcChannels.SHELL_GET_DEFAULT_BROWSER_INFO_CHANNEL, options),
    openWithApplication: (filePath: string, application) =>
      ipcRenderer.invoke(IpcChannels.SHELL_OPEN_WITH_APPLICATION_CHANNEL, {
        filePath,
        ...(application === undefined ? {} : { application }),
      }),
    saveFileAs: (sourcePath: string, suggestedName) =>
      ipcRenderer.invoke(IpcChannels.SHELL_SAVE_FILE_AS_CHANNEL, {
        sourcePath,
        ...(suggestedName === undefined ? {} : { suggestedName }),
      }),
    showItemInFolder: (filePath: string) =>
      ipcRenderer.invoke(IpcChannels.SHELL_SHOW_ITEM_IN_FOLDER_CHANNEL, filePath),
  },
  readMedia: (url: string) => ipcRenderer.invoke(IpcChannels.READ_MEDIA_CHANNEL, url),
  appleSpeech: {
    supportedLocales: () =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_AVAILABLE_CHANNEL, undefined),
    prepare: (locale: string) =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_PREPARE_CHANNEL, locale),
    transcribe: (input: { locale: string; pcm: Uint8Array }) =>
      ipcRenderer.invoke(IpcChannels.APPLE_SPEECH_TRANSCRIBE_CHANNEL, input),
  },
  openSystemSettings: (pane: string) =>
    ipcRenderer.invoke(IpcChannels.OPEN_SYSTEM_SETTINGS_CHANNEL, pane),
  probeRemoteEditors: () => ipcRenderer.invoke(IpcChannels.PROBE_REMOTE_EDITORS_CHANNEL, undefined),
  pasteAsText: () => ipcRenderer.invoke(IpcChannels.PASTE_AS_TEXT_CHANNEL, undefined),
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (typeof action !== "string") return;
      listener(action);
    };

    ipcRenderer.on(IpcChannels.MENU_ACTION_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.MENU_ACTION_CHANNEL, wrappedListener);
    };
  },
  onSnapShotEvent: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
      if (!isSnapShotEvent(event)) return;
      listener(event);
    };

    ipcRenderer.on(IpcChannels.SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.SNAP_SHOT_EVENT_CHANNEL, wrappedListener);
    };
  },
  onQuitShortcut: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, hint: unknown) => {
      if (typeof hint !== "object" || hint === null || !("state" in hint)) return;
      if (hint.state === "up") {
        listener({ state: "up" });
        return;
      }
      if (
        hint.state === "down" &&
        "mode" in hint &&
        (hint.mode === "hold" || hint.mode === "double-click")
      ) {
        listener({ state: "down", mode: hint.mode });
      }
    };

    ipcRenderer.on(IpcChannels.QUIT_SHORTCUT_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.QUIT_SHORTCUT_CHANNEL, wrappedListener);
    };
  },
  getWindowFullscreenState: () => cachedWindowFullscreenState,
  getWindowZoomFactor: () => webFrame.getZoomFactor(),
  onWindowFullscreenStateChange: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, fullscreen: unknown) => {
      if (typeof fullscreen !== "boolean") return;
      listener(fullscreen);
    };

    ipcRenderer.on(IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.WINDOW_FULLSCREEN_STATE_CHANNEL, wrappedListener);
    };
  },
  getUpdateState: () => ipcRenderer.invoke(IpcChannels.UPDATE_GET_STATE_CHANNEL),
  setUpdateChannel: (channel, minimumVersion) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_SET_CHANNEL_CHANNEL, { channel, minimumVersion }),
  checkForUpdate: () => ipcRenderer.invoke(IpcChannels.UPDATE_CHECK_CHANNEL),
  downloadUpdate: () => ipcRenderer.invoke(IpcChannels.UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: (expectedVersion) =>
    ipcRenderer.invoke(IpcChannels.UPDATE_INSTALL_CHANNEL, expectedVersion),
  cliCommand: {
    getState: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_GET_STATE_CHANNEL),
    install: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_INSTALL_CHANNEL),
    uninstall: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_UNINSTALL_CHANNEL),
    addToPath: () => ipcRenderer.invoke(IpcChannels.CLI_COMMAND_ADD_TO_PATH_CHANNEL),
  },
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(IpcChannels.UPDATE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.UPDATE_STATE_CHANNEL, wrappedListener);
    };
  },
  webLinks: {
    setReady: (ready) => ipcRenderer.invoke(IpcChannels.WEB_LINK_READY_CHANNEL, ready),
    onOpen: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, url: unknown) => {
        if (typeof url === "string") listener(url);
      };
      ipcRenderer.on(IpcChannels.WEB_LINK_OPEN_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(IpcChannels.WEB_LINK_OPEN_CHANNEL, wrappedListener);
      };
    },
  },
  appActivation: {
    setReady: (ready) =>
      ipcRenderer.invoke(IpcChannels.DESKTOP_APP_ACTIVATION_READY_CHANNEL, ready),
    complete: (response) =>
      ipcRenderer.invoke(IpcChannels.DESKTOP_APP_ACTIVATION_COMPLETE_CHANNEL, response),
    onRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
        if (typeof request !== "object" || request === null) return;
        listener(request as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IpcChannels.DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL, wrappedListener);
      return () => {
        ipcRenderer.removeListener(
          IpcChannels.DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL,
          wrappedListener,
        );
      };
    },
  },
  preview: {
    setForwardedShortcuts: (shortcuts) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL, shortcuts),
    createTab: (tabId, defaults) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CREATE_TAB_CHANNEL, {
        tabId,
        zoomFactor: defaults?.zoomFactor,
        serverTab: defaults?.serverTab,
        colorScheme: defaults?.colorScheme,
      }),
    closeTab: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_CLOSE_TAB_CHANNEL, { tabId }),
    registerWebview: (tabId, webContentsId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_REGISTER_WEBVIEW_CHANNEL, { tabId, webContentsId }),
    navigate: (tabId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_NAVIGATE_CHANNEL, { tabId, url }),
    goBack: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_GO_BACK_CHANNEL, { tabId }),
    goForward: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_GO_FORWARD_CHANNEL, { tabId }),
    refresh: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_REFRESH_CHANNEL, { tabId }),
    stopLoading: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_STOP_LOADING_CHANNEL, { tabId }),
    zoomIn: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_ZOOM_IN_CHANNEL, { tabId }),
    zoomOut: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_ZOOM_OUT_CHANNEL, { tabId }),
    resetZoom: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_RESET_ZOOM_CHANNEL, { tabId }),
    setZoomFactor: (tabId, zoomFactor) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ZOOM_FACTOR_CHANNEL, { tabId, zoomFactor }),
    hardReload: (tabId) => ipcRenderer.invoke(IpcChannels.PREVIEW_HARD_RELOAD_CHANNEL, { tabId }),
    setColorScheme: (tabId, colorScheme) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_COLOR_SCHEME_CHANNEL, { tabId, colorScheme }),
    setAudioMuted: (tabId, audioMuted) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_AUDIO_MUTED_CHANNEL, { tabId, audioMuted }),
    findInPage: (tabId, text, { forward, newSession }) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_FIND_IN_PAGE_CHANNEL, {
        tabId,
        text,
        forward,
        newSession,
      }),
    stopFindInPage: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_STOP_FIND_IN_PAGE_CHANNEL, { tabId }),
    setShown: (tabId, shown) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_SHOWN_CHANNEL, { tabId, shown }),
    setCaptureDrawn: (tabId, drawn) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_CAPTURE_DRAWN_CHANNEL, { tabId, drawn }),
    openDevTools: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_OPEN_DEVTOOLS_CHANNEL, { tabId }),
    clearCookies: (environmentId, profileId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLEAR_COOKIES_CHANNEL, { environmentId, profileId }),
    clearCache: (environmentId, profileId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CLEAR_CACHE_CHANNEL, { environmentId, profileId }),
    getPreviewConfig: (environmentId, profileId, tunnelLoopback) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_GET_CONFIG_CHANNEL, {
        environmentId,
        profileId,
        tunnelLoopback,
      }),
    onTunnelAccessRequest: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, request: unknown) => {
        if (typeof request !== "object" || request === null) return;
        listener(request as Parameters<typeof listener>[0]);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(
          IpcChannels.PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL,
          wrappedListener,
        );
    },
    resolveTunnelAccess: (requestId, url) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_TUNNEL_ACCESS_RESOLVE_CHANNEL, { requestId, url }),
    forwardPort: (environmentId, remotePort) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_START_CHANNEL, { environmentId, remotePort }),
    stopPortForward: (environmentId, remotePort) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_STOP_CHANNEL, { environmentId, remotePort }),
    listPortForwards: () => ipcRenderer.invoke(IpcChannels.PORT_FORWARD_LIST_CHANNEL),
    sharesLoopback: (environmentId) =>
      ipcRenderer.invoke(IpcChannels.PORT_FORWARD_SHARES_LOOPBACK_CHANNEL, { environmentId }),
    onPortForwards: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, forwards: unknown) => {
        if (!Array.isArray(forwards)) return;
        listener(forwards);
      };
      ipcRenderer.on(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, wrappedListener);
    },
    setAnnotationTheme: (theme) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ANNOTATION_THEME_CHANNEL, { theme }),
    setAnnotationSendEnabled: (tabId, enabled) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL, {
        tabId,
        enabled,
      }),
    annotationVoice: {
      onEvent: (listener) => {
        const onEvent = (_event: Electron.IpcRendererEvent, tabId: string, value: unknown) => {
          if (typeof tabId !== "string" || typeof value !== "object" || value === null) return;
          listener(tabId, value as DesktopPreviewAnnotationVoiceEvent);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL, onEvent);
        return () => ipcRenderer.off(IpcChannels.PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL, onEvent);
      },
      update: (state) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_ANNOTATION_VOICE_STATE_CHANNEL, state),
    },
    pickElement: (tabId, voice) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_PICK_ELEMENT_CHANNEL, { tabId, voice }),
    cancelPickElement: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL, { tabId }),
    captureScreenshot: (tabId) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_CAPTURE_SCREENSHOT_CHANNEL, { tabId }),
    revealArtifact: (path) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_REVEAL_ARTIFACT_CHANNEL, { path }),
    copyArtifactToClipboard: (path) =>
      ipcRenderer.invoke(IpcChannels.PREVIEW_COPY_ARTIFACT_CHANNEL, { path }),
    pictureInPicture: {
      open: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL, { tabId }),
      close: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL, { tabId }),
      onRestore: (listener) => {
        const wrappedListener = (_event: Electron.IpcRendererEvent, tabId: unknown) => {
          if (typeof tabId !== "string") return;
          listener(tabId);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_PICTURE_IN_PICTURE_RESTORE_CHANNEL, wrappedListener);
        return () =>
          ipcRenderer.removeListener(
            IpcChannels.PREVIEW_PICTURE_IN_PICTURE_RESTORE_CHANNEL,
            wrappedListener,
          );
      },
    },
    recording: {
      onInput: (listener) => {
        const wrappedListener = (_event: Electron.IpcRendererEvent, event: unknown) => {
          if (typeof event !== "object" || event === null) return;
          listener(event as DesktopPreviewRecordingInputEvent);
        };
        ipcRenderer.on(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
        return () =>
          ipcRenderer.removeListener(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, wrappedListener);
      },
      startScreencast: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_START_CHANNEL, { tabId }),
      stopScreencast: (tabId) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_STOP_CHANNEL, { tabId }),
      save: (tabId, mimeType, data) =>
        ipcRenderer.invoke(IpcChannels.PREVIEW_RECORDING_SAVE_CHANNEL, {
          tabId,
          mimeType,
          data,
        }),
    },
    onStateChange: (listener) => {
      const wrappedListener = (
        _event: Electron.IpcRendererEvent,
        tabId: unknown,
        state: unknown,
      ) => {
        if (typeof tabId !== "string" || typeof state !== "object" || state === null) return;
        listener(tabId, state as DesktopPreviewTabState);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, wrappedListener);
    },
    onPointerEvent: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, pointerEvent: unknown) => {
        if (typeof pointerEvent !== "object" || pointerEvent === null) return;
        listener(pointerEvent as DesktopPreviewPointerEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, wrappedListener);
    },
    onOpenLink: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, linkEvent: unknown) => {
        if (typeof linkEvent !== "object" || linkEvent === null) return;
        listener(linkEvent as DesktopPreviewOpenLinkEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, wrappedListener);
    },
    onFindResult: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, findEvent: unknown) => {
        if (typeof findEvent !== "object" || findEvent === null) return;
        listener(findEvent as DesktopPreviewFindResultEvent);
      };
      ipcRenderer.on(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, wrappedListener);
    },
  },
  prismux: {
    getDaemonInfo: () => ipcRenderer.invoke(IpcChannels.PRISMUX_GET_DAEMON_INFO_CHANNEL),
    onDaemonReady: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (
          typeof payload !== "object" ||
          payload === null ||
          typeof (payload as { baseUrl?: unknown }).baseUrl !== "string" ||
          typeof (payload as { token?: unknown }).token !== "string" ||
          typeof (payload as { ready?: unknown }).ready !== "boolean"
        ) {
          return;
        }
        listener(payload as PrismuxDaemonInfo);
      };
      ipcRenderer.on(IpcChannels.PRISMUX_DAEMON_READY_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PRISMUX_DAEMON_READY_CHANNEL, wrappedListener);
    },
    getWindowOcclusion: () => ipcRenderer.invoke(IpcChannels.PRISMUX_GET_WINDOW_OCCLUSION_CHANNEL),
    onWindowOcclusionChange: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (
          typeof payload !== "object" ||
          payload === null ||
          typeof (payload as { occluded?: unknown }).occluded !== "boolean" ||
          typeof (payload as { reason?: unknown }).reason !== "string"
        ) {
          return;
        }
        listener(payload as PrismuxWindowOcclusion);
      };
      ipcRenderer.on(IpcChannels.PRISMUX_WINDOW_OCCLUSION_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PRISMUX_WINDOW_OCCLUSION_CHANNEL, wrappedListener);
    },
    pickWallpaperFiles: () => ipcRenderer.invoke(IpcChannels.PRISMUX_PICK_WALLPAPER_FILES_CHANNEL),
    pickWallpaperDirectory: () =>
      ipcRenderer.invoke(IpcChannels.PRISMUX_PICK_WALLPAPER_DIRECTORY_CHANNEL),
    setUpdateFeedUrl: (url) =>
      ipcRenderer.invoke(IpcChannels.PRISMUX_SET_UPDATE_FEED_URL_CHANNEL, url),
    installDownloadedUpdate: (request) =>
      ipcRenderer.invoke(IpcChannels.PRISMUX_INSTALL_DOWNLOADED_UPDATE_CHANNEL, request),
    setKeepAwake: (enabled) =>
      ipcRenderer.invoke(IpcChannels.PRISMUX_SET_KEEP_AWAKE_CHANNEL, enabled),
    getKeepAwakeState: () => ipcRenderer.invoke(IpcChannels.PRISMUX_GET_KEEP_AWAKE_STATE_CHANNEL),
    setTrayRunningAgentsCount: (count, extra) =>
      ipcRenderer.invoke(IpcChannels.PRISMUX_SET_TRAY_RUNNING_AGENTS_CHANNEL, {
        count: Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0,
        ...(extra && "mobileUrl" in extra ? { mobileUrl: extra.mobileUrl ?? null } : {}),
      }),
    onTrayAction: (listener) => {
      const wrappedListener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
        if (
          typeof payload !== "object" ||
          payload === null ||
          ((payload as { action?: unknown }).action !== "open-mobile-connect" &&
            (payload as { action?: unknown }).action !== "open-mobile-simulator")
        ) {
          return;
        }
        listener(payload as PrismuxTrayActionPayload);
      };
      ipcRenderer.on(IpcChannels.PRISMUX_TRAY_ACTION_CHANNEL, wrappedListener);
      return () =>
        ipcRenderer.removeListener(IpcChannels.PRISMUX_TRAY_ACTION_CHANNEL, wrappedListener);
    },
    reloadWindow: () => ipcRenderer.invoke(IpcChannels.PRISMUX_RELOAD_WINDOW_CHANNEL),
    forceReloadWindow: () => ipcRenderer.invoke(IpcChannels.PRISMUX_FORCE_RELOAD_WINDOW_CHANNEL),
    relaunchApp: () => ipcRenderer.invoke(IpcChannels.PRISMUX_RELAUNCH_APP_CHANNEL),
    toggleDevTools: () => ipcRenderer.invoke(IpcChannels.PRISMUX_TOGGLE_DEVTOOLS_CHANNEL),
  },
} satisfies DesktopBridge);
