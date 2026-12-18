// serve-sim's preview socket accepts shell commands; use typed actions to avoid arbitrary host execution.
import {
  type DeviceActionInput,
  type DeviceActionType,
  type DeviceForegroundApp,
  type DeviceNetworkDiagnostics,
  DeviceOperationError,
  DeviceActionUnavailableError,
  type DeviceOrientation,
  type DevicePlatform,
  type DeviceSettings,
  type DeviceTextSize,
} from "@prismux/core-contracts";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { detectHostHttpProxy, normalizeProxyForAndroidEmulator } from "./AndroidAvdManager.ts";
import type { DeviceHostReady } from "./DeviceHost.ts";

type Runner = DeviceHostReady["run"];

export const AGENT_DEVICE_IME_HELPER =
  "com.callstack.agentdevice.imehelper/.TestInputMethodService";
const GBOARD_IME = "com.google.android.inputmethod.latin/com.android.inputmethod.latin.LatinIME";

/** Tracks the most recent location applied via tools so Android/iOS detail reads echo it reliably. */
const lastKnownLocations = new Map<
  string,
  { readonly latitude: number; readonly longitude: number } | null
>();

const decodeAxStatus = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);
const encodePushPayload = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

const IOS_ACTIONS: ReadonlySet<DeviceActionType> = new Set([
  "setAppearance",
  "setTextSize",
  "setToggle",
  "setLiquidGlass",
  "setColorFilter",
  "setLocation",
  "clearLocation",
  "setPermission",
  "openUrl",
  "launchApp",
  "terminateApp",
  "sendPush",
  "setLocale",
  "inputText",
]);

const ANDROID_ACTIONS: ReadonlySet<DeviceActionType> = new Set([
  "setAppearance",
  "setTextSize",
  "setToggle",
  "setOrientation",
  "setLocation",
  "clearLocation",
  "setPermission",
  "openUrl",
  "launchApp",
  "terminateApp",
  "setLocale",
  "setProxy",
  "syncHostProxy",
  "reversePort",
  "removeReversePort",
  "inputText",
  "restoreIme",
  "setIme",
]);

const IOS_TOGGLES = new Set([
  "reduceMotion",
  "increaseContrast",
  "reduceTransparency",
  "showBorders",
  "voiceOver",
]);
const ANDROID_TOGGLES = new Set(["reduceMotion", "networkEnabled"]);

const supportsAction = (platform: DevicePlatform, input: DeviceActionInput): boolean => {
  const actions = platform === "ios" ? IOS_ACTIONS : ANDROID_ACTIONS;
  if (!actions.has(input.type)) return false;
  if (input.type === "setToggle") {
    return (platform === "ios" ? IOS_TOGGLES : ANDROID_TOGGLES).has(input.setting);
  }
  return true;
};

const ok = (operation: string) => (result: { code: number; stderr: string; stdout: string }) =>
  result.code === 0
    ? Effect.succeed(result.stdout)
    : Effect.fail(
        new DeviceOperationError({
          operation,
          reason: "command_failed",
          exitCode: result.code,
          cause: result,
        }),
      );

const LOCALE_DEFAULTS: Readonly<
  Record<string, { readonly language: string; readonly country: string }>
> = {
  zh: { language: "zh", country: "CN" },
  "zh-cn": { language: "zh", country: "CN" },
  "zh-hans": { language: "zh", country: "CN" },
  "zh-tw": { language: "zh", country: "TW" },
  "zh-hant": { language: "zh", country: "TW" },
  "zh-hk": { language: "zh", country: "HK" },
  en: { language: "en", country: "US" },
  "en-us": { language: "en", country: "US" },
  "en-gb": { language: "en", country: "GB" },
  ja: { language: "ja", country: "JP" },
  ko: { language: "ko", country: "KR" },
  de: { language: "de", country: "DE" },
  fr: { language: "fr", country: "FR" },
  es: { language: "es", country: "ES" },
  pt: { language: "pt", country: "BR" },
  "pt-br": { language: "pt", country: "BR" },
  ru: { language: "ru", country: "RU" },
  sv: { language: "sv", country: "SE" },
};

export interface NormalizedDeviceLocale {
  readonly bcp47: string;
  readonly language: string;
  readonly country: string;
  readonly iosLocale: string;
}

export function normalizeDeviceLocale(raw: string): NormalizedDeviceLocale {
  const cleaned = raw.trim().replaceAll("_", "-");
  const lower = cleaned.toLowerCase();
  const preset = LOCALE_DEFAULTS[lower];
  if (preset) {
    return {
      bcp47: `${preset.language}-${preset.country}`,
      language: preset.language,
      country: preset.country,
      iosLocale: `${preset.language}_${preset.country}`,
    };
  }
  const parts = cleaned.split("-").filter(Boolean);
  const language = (parts[0] ?? "en").toLowerCase();
  const regionPart = parts.find((part, idx) => idx > 0 && /^[a-z]{2}$/iu.test(part));
  const fallback = LOCALE_DEFAULTS[language];
  const country = (regionPart ?? fallback?.country ?? "US").toUpperCase();
  return {
    bcp47: `${language}-${country}`,
    language,
    country,
    iosLocale: `${language}_${country}`,
  };
}

export function parseAndroidActiveLocale(
  amGetConfigOutput: string | undefined,
): string | undefined {
  if (!amGetConfigOutput) return undefined;
  // Example: `config: mcc310-mnc260-zh-rCN-ldltr-sw411dp-w411dp-h890dp-normal-notlong-port-notnight-420dpi-...`
  // Also handles BCP-47 tags like `b+zh+Hans+CN` emitted by Android 13+.
  const bcpMatch = /\bb\+([a-z]{2,3})(?:\+[A-Za-z]{4})?\+([A-Z]{2})\b/u.exec(amGetConfigOutput);
  if (bcpMatch) {
    return `${bcpMatch[1]!.toLowerCase()}-${bcpMatch[2]!.toUpperCase()}`;
  }
  const regionMatch = /(?:^|-)([a-z]{2})-r([A-Z]{2})(?=-|$)/u.exec(amGetConfigOutput);
  if (regionMatch) {
    return `${regionMatch[1]!.toLowerCase()}-${regionMatch[2]!.toUpperCase()}`;
  }
  return undefined;
}

export function isAgentDeviceTestIme(imeId: string | undefined | null): boolean {
  return typeof imeId === "string" && imeId.includes("agentdevice.imehelper");
}

const IOS_TEXT_SIZES: Record<DeviceTextSize, string> = {
  small: "small",
  default: "large",
  large: "extra-extra-large",
  "extra-large": "accessibility-large",
};
const ANDROID_TEXT_SIZES: Record<DeviceTextSize, string> = {
  small: "0.85",
  default: "1.0",
  large: "1.15",
  "extra-large": "1.3",
};

const textSizeFromIos = (category: string): DeviceTextSize | undefined => {
  const entry = (Object.entries(IOS_TEXT_SIZES) as Array<[DeviceTextSize, string]>).find(
    ([, value]) => value === category,
  );
  if (entry) return entry[0];
  if (category.startsWith("accessibility")) return "extra-large";
  if (category === "extra-small" || category === "small" || category === "medium") return "small";
  return category.includes("extra") ? "large" : "default";
};

const textSizeFromAndroid = (scale: number): DeviceTextSize => {
  if (scale <= 0.9) return "small";
  if (scale >= 1.25) return "extra-large";
  if (scale >= 1.1) return "large";
  return "default";
};

const IOS_TOGGLE_OPTIONS: Record<string, string> = {
  reduceMotion: "reduce-motion",
  increaseContrast: "increase-contrast",
  reduceTransparency: "reduce-transparency",
  showBorders: "show-borders",
  voiceOver: "voiceover",
};

const IOS_TCC_SERVICES: Record<string, string> = {
  camera: "camera",
  microphone: "microphone",
  photos: "photos",
  contacts: "contacts",
  calendar: "calendar",
  reminders: "reminders",
  motion: "motion",
  "media-library": "media-library",
  faceid: "faceid",
};

const ANDROID_PERMISSIONS: Record<string, ReadonlyArray<string>> = {
  camera: ["android.permission.CAMERA"],
  microphone: ["android.permission.RECORD_AUDIO"],
  photos: ["android.permission.READ_MEDIA_IMAGES", "android.permission.READ_EXTERNAL_STORAGE"],
  contacts: ["android.permission.READ_CONTACTS", "android.permission.WRITE_CONTACTS"],
  calendar: ["android.permission.READ_CALENDAR", "android.permission.WRITE_CALENDAR"],
  location: [
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.ACCESS_COARSE_LOCATION",
  ],
  notifications: ["android.permission.POST_NOTIFICATIONS"],
  motion: ["android.permission.ACTIVITY_RECOGNITION"],
};

// Android numbers rotations from the display's natural orientation and the emulator's accelerometer
// reports gravity in that same frame, so both tables are keyed by the orientation a portrait-native
// device shows at each rotation.
const ANDROID_GRAVITY: Record<DeviceOrientation, string> = {
  portrait: "0:9.81:0",
  landscape_left: "9.81:0:0",
  portrait_upside_down: "0:-9.81:0",
  landscape_right: "-9.81:0:0",
};
const ANDROID_ROTATION: Record<DeviceOrientation, string> = {
  portrait: "0",
  landscape_left: "1",
  portrait_upside_down: "2",
  landscape_right: "3",
};
const ROTATION_INDEX_TO_ORIENTATION: ReadonlyArray<DeviceOrientation> = [
  "portrait",
  "landscape_left",
  "portrait_upside_down",
  "landscape_right",
];
// A landscape-native tablet sits a quarter turn further along that sequence: its portrait is
// rotation 3 and its landscape is rotation 0.
const ANDROID_LANDSCAPE_NATIVE_ROTATION: Record<DeviceOrientation, DeviceOrientation> = {
  portrait: "landscape_right",
  landscape_left: "portrait",
  portrait_upside_down: "landscape_left",
  landscape_right: "portrait_upside_down",
};
const ANDROID_LANDSCAPE_NATIVE_INVERSE: Record<DeviceOrientation, DeviceOrientation> = {
  landscape_right: "portrait",
  portrait: "landscape_left",
  landscape_left: "portrait_upside_down",
  portrait_upside_down: "landscape_right",
};

// `wm size` reports the natural-orientation size; an `Override size:` line is what the window
// manager uses and is printed after `Physical size:`.
const isLandscapeNative = (wmSize: string | undefined) => {
  const size = wmSize ? [...wmSize.matchAll(/size: (\d+)x(\d+)/g)].at(-1) : undefined;
  return size !== undefined && Number(size[1]) > Number(size[2]);
};

export function parseAndroidOrientation(
  dumpsysWindow: string | undefined,
  landscapeNative = false,
): DeviceOrientation | undefined {
  if (!dumpsysWindow) return undefined;
  let index: number | undefined;
  const named = /mCurrentRotation=ROTATION_(0|90|180|270)/u.exec(dumpsysWindow);
  if (named) {
    index = Number(named[1]) / 90;
  } else {
    const numeric = /(?:mCurrentRotation|SurfaceOrientation)\s*[:=]\s*([0-3])\b/u.exec(
      dumpsysWindow,
    );
    if (numeric) index = Number(numeric[1]);
  }
  if (index === undefined) return undefined;
  const raw = ROTATION_INDEX_TO_ORIENTATION[index];
  if (!raw) return undefined;
  return landscapeNative ? ANDROID_LANDSCAPE_NATIVE_INVERSE[raw] : raw;
}

export function parseAndroidLocation(
  dumpsysLocation: string | undefined,
): { readonly latitude: number; readonly longitude: number } | undefined {
  if (!dumpsysLocation) return undefined;
  const match = /Location\[(?:gps|fused|network)\s+(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/iu.exec(
    dumpsysLocation,
  );
  if (!match) return undefined;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return undefined;
  }
  return { latitude, longitude };
}

export function parseAndroidNetworkDiagnostics(input: {
  readonly wifiOn?: string | undefined;
  readonly mobileData?: string | undefined;
  readonly airplaneMode?: string | undefined;
  readonly connectivityDump?: string | undefined;
  readonly httpProxy?: string | undefined;
  readonly hostProxyDetected?: string | null | undefined;
  readonly dns1?: string | undefined;
  readonly dns2?: string | undefined;
  readonly reverseList?: string | undefined;
}): {
  readonly networkEnabled: boolean | undefined;
  readonly diagnostics: DeviceNetworkDiagnostics;
} {
  const wifiEnabled = input.wifiOn === "1" ? true : input.wifiOn === "0" ? false : undefined;
  const mobileDataEnabled =
    input.mobileData === "1" ? true : input.mobileData === "0" ? false : undefined;
  const airplaneMode =
    input.airplaneMode === "1" ? true : input.airplaneMode === "0" ? false : undefined;
  const dump = input.connectivityDump ?? "";
  let activeNetwork: DeviceNetworkDiagnostics["activeNetwork"] = "unknown";
  if (airplaneMode === true) {
    activeNetwork = "none";
  } else if (/Active default network:\s*none/iu.test(dump)) {
    activeNetwork = "none";
  } else if (
    /type:\s*WIFI\b[^\n]*CONNECTED/iu.test(dump) ||
    /Transports:\s*WIFI\b[^\n]*CONNECTED/iu.test(dump)
  ) {
    activeNetwork = "wifi";
  } else if (
    /type:\s*MOBILE\b[^\n]*CONNECTED/iu.test(dump) ||
    /Transports:\s*CELLULAR\b[^\n]*CONNECTED/iu.test(dump)
  ) {
    activeNetwork = "mobile";
  } else if (/type:\s*ETHERNET\b[^\n]*CONNECTED/iu.test(dump)) {
    activeNetwork = "ethernet";
  } else if (wifiEnabled === true) {
    activeNetwork = "wifi";
  } else if (mobileDataEnabled === true) {
    activeNetwork = "mobile";
  } else if (wifiEnabled === false && mobileDataEnabled === false) {
    activeNetwork = "none";
  }

  let networkEnabled: boolean | undefined;
  if (airplaneMode === true) {
    networkEnabled = false;
  } else if (
    activeNetwork === "wifi" ||
    activeNetwork === "mobile" ||
    activeNetwork === "ethernet"
  ) {
    networkEnabled = true;
  } else if (wifiEnabled === true || mobileDataEnabled === true) {
    networkEnabled = true;
  } else if (
    wifiEnabled === false &&
    (mobileDataEnabled === false || mobileDataEnabled === undefined)
  ) {
    networkEnabled = false;
  }

  const rawProxy = input.httpProxy?.trim();
  const httpProxy = rawProxy && rawProxy !== "null" && rawProxy !== ":0" ? rawProxy : null;
  const dnsSet = new Set<string>();
  for (const candidate of [input.dns1, input.dns2]) {
    const trimmed = candidate?.trim();
    if (trimmed && trimmed !== "null") dnsSet.add(trimmed);
  }
  const dnsMatch = /DnsAddresses:\s*\[\s*([^\]]+)\]/iu.exec(dump);
  if (dnsMatch?.[1]) {
    for (const entry of dnsMatch[1].split(/[,\s]+/u)) {
      const cleaned = entry.replace(/^\//u, "").trim();
      if (cleaned) dnsSet.add(cleaned);
    }
  }
  const reversePorts = (input.reverseList ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.includes("tcp:"));

  return {
    networkEnabled,
    diagnostics: {
      activeNetwork,
      ...(wifiEnabled !== undefined ? { wifiEnabled } : {}),
      ...(mobileDataEnabled !== undefined ? { mobileDataEnabled } : {}),
      ...(airplaneMode !== undefined ? { airplaneMode } : {}),
      httpProxy,
      hostProxyDetected: input.hostProxyDetected ?? null,
      ...(dnsSet.size > 0 ? { dnsServers: [...dnsSet] } : {}),
      ...(reversePorts.length > 0 ? { reversePorts } : {}),
    },
  };
}

export const runDeviceAction = Effect.fn("DeviceActions.run")(function* (
  ready: DeviceHostReady,
  platform: DevicePlatform,
  input: DeviceActionInput,
) {
  if (!supportsAction(platform, input)) {
    return yield* new DeviceActionUnavailableError({
      operation: input.type,
      platform,
      reason: "unsupported",
    });
  }
  if (platform === "ios") return yield* runIos(ready, input);
  return yield* runAndroid(ready.run, input);
});

const simctl = (run: Runner, udid: string, args: ReadonlyArray<string>, operation: string) =>
  run("xcrun", ["simctl", ...args.slice(0, 1), udid, ...args.slice(1)]).pipe(
    Effect.flatMap(ok(operation)),
  );

const axSettings = Effect.fn("DeviceActions.axSettings")(function* (
  ready: DeviceHostReady,
  udid: string,
  args: ReadonlyArray<string>,
) {
  const helper = ready.helpers.serveSimAxSettings;
  if (!helper) {
    return yield* new DeviceActionUnavailableError({
      operation: "accessibility",
      platform: "ios",
      reason: "helper_missing",
    });
  }
  return yield* ready
    .run("xcrun", ["simctl", "spawn", udid, helper, ...args])
    .pipe(Effect.flatMap(ok("accessibility")));
});

const runIos = Effect.fn("DeviceActions.runIos")(function* (
  ready: DeviceHostReady,
  input: DeviceActionInput,
) {
  const udid = input.deviceId;
  const { run } = ready;
  switch (input.type) {
    case "setAppearance":
      yield* simctl(run, udid, ["ui", "appearance", input.value], "appearance");
      return;
    case "setTextSize":
      yield* simctl(run, udid, ["ui", "content_size", IOS_TEXT_SIZES[input.value]], "text size");
      return;
    case "setToggle":
      if (input.setting === "increaseContrast") {
        yield* simctl(
          run,
          udid,
          ["ui", "increase_contrast", input.value ? "enabled" : "disabled"],
          "increase contrast",
        );
        return;
      }
      yield* axSettings(ready, udid, [
        "set",
        IOS_TOGGLE_OPTIONS[input.setting]!,
        input.value ? "on" : "off",
      ]);
      return;
    case "setLiquidGlass":
      yield* axSettings(ready, udid, ["set", "liquid-glass", input.value]);
      return;
    case "setColorFilter":
      yield* axSettings(ready, udid, ["set", "color-filter", input.value]);
      return;
    case "setLocation":
      yield* simctl(
        run,
        udid,
        ["location", "set", `${input.latitude},${input.longitude}`],
        "location",
      );
      lastKnownLocations.set(udid, { latitude: input.latitude, longitude: input.longitude });
      return;
    case "clearLocation":
      yield* simctl(run, udid, ["location", "clear"], "location");
      lastKnownLocations.set(udid, null);
      return;
    case "setPermission": {
      if (input.permission === "notifications") {
        // simctl lacks notification permissions; serve-sim edits the BulletinBoard plist.
        yield* serveSimPermissions(ready, udid, input);
        return;
      }
      const service =
        input.permission === "location" ? "location" : IOS_TCC_SERVICES[input.permission];
      if (!service)
        return yield* new DeviceActionUnavailableError({
          operation: "permission",
          platform: "ios",
          reason: "unsupported",
        });
      yield* simctl(run, udid, ["privacy", input.decision, service, input.appId], "permission");
      return;
    }
    case "openUrl":
      yield* simctl(run, udid, ["openurl", input.url], "open url");
      return;
    case "launchApp":
      yield* simctl(run, udid, ["launch", input.appId], "launch");
      return;
    case "terminateApp":
      yield* simctl(run, udid, ["terminate", input.appId], "terminate");
      return;
    case "sendPush": {
      const payload =
        typeof input.payload === "string" ? { aps: { alert: input.payload } } : input.payload;
      const encoded = yield* encodePushPayload(payload).pipe(
        Effect.mapError(
          (cause) =>
            new DeviceOperationError({ operation: "push", reason: "invalid_payload", cause }),
        ),
      );
      yield* run("xcrun", ["simctl", "push", udid, input.appId, "-"], { stdin: encoded }).pipe(
        Effect.flatMap(ok("push")),
      );
      return;
    }
    case "setLocale": {
      const normalized = normalizeDeviceLocale(input.locale);
      yield* run("xcrun", [
        "simctl",
        "spawn",
        udid,
        "defaults",
        "write",
        "-g",
        "AppleLanguages",
        "-array",
        normalized.bcp47,
      ]).pipe(Effect.flatMap(ok("locale")));
      yield* run("xcrun", [
        "simctl",
        "spawn",
        udid,
        "defaults",
        "write",
        "-g",
        "AppleLocale",
        "-string",
        normalized.iosLocale,
      ]).pipe(Effect.flatMap(ok("locale")));
      return;
    }
    case "inputText": {
      yield* run("xcrun", ["simctl", "pbcopy", udid], { stdin: input.text }).pipe(
        Effect.flatMap(ok("input text")),
      );
      return;
    }
    case "shake":
    case "setOrientation":
    case "setProxy":
    case "syncHostProxy":
    case "reversePort":
    case "removeReversePort":
    case "restoreIme":
    case "setIme":
      return yield* new DeviceActionUnavailableError({
        operation: input.type,
        platform: "ios",
        reason: "unsupported",
      });
  }
});

const serveSimPermissions = Effect.fn("DeviceActions.serveSimPermissions")(function* (
  ready: DeviceHostReady,
  udid: string,
  input: Extract<DeviceActionInput, { type: "setPermission" }>,
) {
  const cli = ready.helpers.serveSimCli;
  if (!cli)
    return yield* new DeviceActionUnavailableError({
      operation: "permission",
      platform: "ios",
      reason: "helper_missing",
    });
  yield* ready
    .run(ready.nodePath, [
      cli,
      "permissions",
      input.decision,
      input.permission,
      input.appId,
      "-d",
      udid,
    ])
    .pipe(Effect.flatMap(ok("permission")));
});

const adb = (run: Runner, serial: string, args: ReadonlyArray<string>, operation: string) =>
  run("adb", ["-s", serial, ...args]).pipe(Effect.flatMap(ok(operation)));

// adb shell joins arguments without escaping before the device's shell parses them.
const androidShellWord = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** Resolves the best non-imehelper default IME on an Android device so soft keyboards never stay hidden. */
export const resolveAndroidUserIme = Effect.fn("DeviceActions.resolveAndroidUserIme")(function* (
  run: Runner,
  serial: string,
): Effect.fn.Return<string | null> {
  const shell = (args: ReadonlyArray<string>) =>
    quiet(
      adb(run, serial, ["shell", ...args.map(androidShellWord)], "ime").pipe(
        Effect.map((s) => s.trim()),
      ),
    );
  const current = yield* shell(["settings", "get", "secure", "default_input_method"]);
  if (current && current !== "null" && !isAgentDeviceTestIme(current)) {
    return current;
  }
  const previous = yield* shell([
    "settings",
    "get",
    "secure",
    "agent_device_ime_helper_previous_ime",
  ]);
  if (previous && previous !== "null" && !isAgentDeviceTestIme(previous)) {
    return previous;
  }
  const listed = yield* shell(["ime", "list", "-s"]);
  const candidates = (listed ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !isAgentDeviceTestIme(line));
  return (
    candidates.find((entry) => entry === GBOARD_IME || entry.includes("inputmethod.latin")) ??
    candidates[0] ??
    null
  );
});

/** Restores the user's real IME whenever Android default_input_method is stuck on agent-device imehelper. */
export const restoreAndroidUserIme = Effect.fn("DeviceActions.restoreAndroidUserIme")(function* (
  run: Runner,
  serial: string,
  preferredIme?: string | null,
): Effect.fn.Return<string | null> {
  const shell = (args: ReadonlyArray<string>) =>
    quiet(
      adb(run, serial, ["shell", ...args.map(androidShellWord)], "ime").pipe(
        Effect.map((s) => s.trim()),
      ),
    );
  const current = yield* shell(["settings", "get", "secure", "default_input_method"]);
  if (current && current !== "null" && !isAgentDeviceTestIme(current)) {
    return current;
  }
  const target =
    preferredIme && !isAgentDeviceTestIme(preferredIme)
      ? preferredIme
      : yield* resolveAndroidUserIme(run, serial);
  if (!target) return null;
  yield* shell(["ime", "enable", target]);
  yield* shell(["ime", "set", target]);
  return target;
});

function escapeAndroidInputTextAscii(text: string): string {
  // `adb shell input text` treats `%s` as space and requires shell-safe escaping.
  return text.replaceAll(" ", "%s");
}

const runAndroid = Effect.fn("DeviceActions.runAndroid")(function* (
  run: Runner,
  input: DeviceActionInput,
) {
  const serial = input.deviceId;
  const shell = (args: ReadonlyArray<string>, operation: string) =>
    adb(run, serial, ["shell", ...args.map(androidShellWord)], operation);
  switch (input.type) {
    case "setAppearance":
      yield* shell(["cmd", "uimode", "night", input.value === "dark" ? "yes" : "no"], "appearance");
      return;
    case "setTextSize":
      yield* shell(
        ["settings", "put", "system", "font_scale", ANDROID_TEXT_SIZES[input.value]],
        "text size",
      );
      return;
    case "setToggle":
      if (input.setting === "networkEnabled") {
        const state = input.value ? "enable" : "disable";
        if (input.value) {
          yield* quiet(shell(["settings", "put", "global", "airplane_mode_on", "0"], "network"));
        }
        yield* shell(["svc", "wifi", state], "network");
        yield* shell(["svc", "data", state], "network");
        return;
      }
      if (input.setting === "reduceMotion") {
        const scale = input.value ? "0" : "1";
        for (const key of [
          "animator_duration_scale",
          "transition_animation_scale",
          "window_animation_scale",
        ]) {
          yield* shell(["settings", "put", "global", key, scale], "reduce motion");
        }
        return;
      }
      return yield* new DeviceActionUnavailableError({
        operation: input.type,
        platform: "android",
        reason: "unsupported",
      });
    case "setOrientation": {
      const wmSize = yield* quiet(shell(["wm", "size"], "orientation"));
      const rotation = isLandscapeNative(wmSize)
        ? ANDROID_LANDSCAPE_NATIVE_ROTATION[input.value]
        : input.value;
      // `user-rotation lock` only rotates window content on recent images; the display the
      // encoder captures stays put. Tilting the emulator's accelerometer rotates it for real, so
      // that is used whenever the target is an emulator.
      if (serial.startsWith("emulator-")) {
        yield* shell(["settings", "put", "system", "accelerometer_rotation", "1"], "orientation");
        yield* shell(["cmd", "window", "user-rotation", "free"], "orientation");
        yield* adb(
          run,
          serial,
          ["emu", "sensor", "set", "acceleration", ANDROID_GRAVITY[rotation]],
          "orientation",
        );
        return;
      }
      yield* shell(
        ["cmd", "window", "user-rotation", "lock", ANDROID_ROTATION[rotation]],
        "orientation",
      );
      return;
    }
    case "setLocation":
      yield* adb(
        run,
        serial,
        ["emu", "geo", "fix", String(input.longitude), String(input.latitude)],
        "location",
      );
      lastKnownLocations.set(serial, { latitude: input.latitude, longitude: input.longitude });
      return;
    case "clearLocation":
      lastKnownLocations.set(serial, null);
      return;
    case "setPermission": {
      const permissions = ANDROID_PERMISSIONS[input.permission];
      if (!permissions) {
        return yield* new DeviceActionUnavailableError({
          operation: "permission",
          platform: "android",
          reason: "unsupported",
        });
      }
      const verb = input.decision === "grant" ? "grant" : "revoke";
      const results = yield* Effect.forEach(permissions, (permission) =>
        shell(["pm", verb, input.appId, permission], "permission").pipe(Effect.result),
      );
      const failure = results.find(Result.isFailure);
      if (failure && !results.some(Result.isSuccess)) return yield* failure.failure;
      return;
    }
    case "openUrl":
      yield* shell(
        ["am", "start", "-a", "android.intent.action.VIEW", "-d", input.url],
        "open url",
      );
      return;
    case "launchApp":
      yield* shell(
        ["monkey", "-p", input.appId, "-c", "android.intent.category.LAUNCHER", "1"],
        "launch",
      );
      return;
    case "terminateApp":
      yield* shell(["am", "force-stop", input.appId], "terminate");
      return;
    case "setLocale": {
      const normalized = normalizeDeviceLocale(input.locale);
      const currentConfigOut = yield* quiet(shell(["am", "get-config"], "locale"));
      const activeBefore = parseAndroidActiveLocale(currentConfigOut);
      const alreadyActive =
        activeBefore !== undefined && activeBefore.toLowerCase() === normalized.bcp47.toLowerCase();

      // Root is required on Android 8-15 to persist `persist.sys.locale` and restart zygote so
      // SystemUI/Launcher/Settings immediately adopt the new locale.
      let hasRoot = false;
      const uidBefore = yield* quiet(shell(["id", "-u"], "locale"));
      if (uidBefore?.trim() === "0") {
        hasRoot = true;
      } else {
        const rootRes = yield* quiet(adb(run, serial, ["root"], "locale"));
        if (rootRes !== undefined && !/cannot run as root/iu.test(rootRes)) {
          yield* quiet(adb(run, serial, ["wait-for-device"], "locale"));
          const uidAfter = yield* quiet(shell(["id", "-u"], "locale"));
          hasRoot = uidAfter?.trim() === "0";
        }
      }

      yield* quiet(shell(["setprop", "persist.sys.locale", normalized.bcp47], "locale"));
      yield* quiet(shell(["setprop", "persist.sys.language", normalized.language], "locale"));
      yield* quiet(shell(["setprop", "persist.sys.country", normalized.country], "locale"));
      yield* shell(["settings", "put", "system", "system_locales", normalized.bcp47], "locale");

      if (hasRoot && !alreadyActive) {
        // Soft-restart Android framework (zygote) so running SystemUI/Launcher/Settings reload locale.
        yield* quiet(shell(["setprop", "ctl.restart", "zygote"], "locale"));
        for (let attempt = 0; attempt < 15; attempt += 1) {
          yield* Effect.sleep("1 second");
          const svc = yield* quiet(shell(["service", "check", "activity"], "locale"));
          if (svc && /found/iu.test(svc)) {
            const afterCfg = yield* quiet(shell(["am", "get-config"], "locale"));
            if (parseAndroidActiveLocale(afterCfg) !== undefined) break;
          }
        }
      } else {
        yield* quiet(
          shell(["am", "broadcast", "-a", "android.intent.action.LOCALE_CHANGED"], "locale"),
        );
      }
      return;
    }
    case "setProxy": {
      const normalized = normalizeProxyForAndroidEmulator(input.proxy);
      yield* shell(["settings", "put", "global", "http_proxy", normalized ?? ":0"], "proxy");
      return;
    }
    case "syncHostProxy": {
      const hostProxy = yield* Effect.promise(() => detectHostHttpProxy()).pipe(
        Effect.orElseSucceed(() => null),
      );
      const normalized = normalizeProxyForAndroidEmulator(hostProxy);
      yield* shell(["settings", "put", "global", "http_proxy", normalized ?? ":0"], "proxy");
      return;
    }
    case "reversePort": {
      const hostPort = input.hostPort ?? input.devicePort;
      yield* adb(
        run,
        serial,
        ["reverse", `tcp:${input.devicePort}`, `tcp:${hostPort}`],
        "reverse port",
      );
      return;
    }
    case "removeReversePort": {
      yield* adb(
        run,
        serial,
        ["reverse", "--remove", `tcp:${input.devicePort}`],
        "remove reverse port",
      );
      return;
    }
    case "inputText": {
      const text = input.text;
      if (!text) return;
      // Fast ASCII path never switches default_input_method.
      if (/^[\x20-\x7e]+$/u.test(text) && !/[&|;<>()`$"\\']/u.test(text)) {
        yield* shell(["input", "text", escapeAndroidInputTextAscii(text)], "input text");
        return;
      }
      // Unicode / CJK path temporarily uses imehelper base64 broadcast, then always restores the user IME.
      const previousIme = yield* resolveAndroidUserIme(run, serial);
      const encoded = Buffer.from(text, "utf8").toString("base64");
      yield* Effect.gen(function* () {
        yield* quiet(shell(["ime", "enable", AGENT_DEVICE_IME_HELPER], "input text"));
        const setRes = yield* shell(["ime", "set", AGENT_DEVICE_IME_HELPER], "input text").pipe(
          Effect.result,
        );
        if (Result.isSuccess(setRes)) {
          yield* shell(
            [
              "am",
              "broadcast",
              "-p",
              "com.callstack.agentdevice.imehelper",
              "-a",
              "com.callstack.agentdevice.imehelper.ACTION_INPUT_TEXT_B64",
              "--es",
              "protocol",
              "android-ime-helper-v1",
              "--es",
              "text",
              encoded,
            ],
            "input text",
          );
          return;
        }
        // Fallback if imehelper is not installed: set clipboard via cmd clipboard + send paste keycode (279).
        yield* shell(["cmd", "clipboard", "set", "text", text], "input text");
        yield* shell(["input", "keyevent", "279"], "input text");
      }).pipe(
        Effect.ensuring(
          previousIme
            ? quiet(shell(["ime", "set", previousIme], "restore ime")).pipe(Effect.asVoid)
            : restoreAndroidUserIme(run, serial).pipe(Effect.asVoid),
        ),
      );
      return;
    }
    case "restoreIme":
      yield* restoreAndroidUserIme(run, serial);
      return;
    case "setIme":
      yield* shell(["ime", "enable", input.imeId], "ime");
      yield* shell(["ime", "set", input.imeId], "ime");
      return;
    case "setLiquidGlass":
    case "setColorFilter":
    case "shake":
    case "sendPush":
      return yield* new DeviceActionUnavailableError({
        operation: input.type,
        platform: "android",
        reason: "unsupported",
      });
  }
});

export const readDeviceDetail = Effect.fn("DeviceActions.readDetail")(function* (
  ready: DeviceHostReady,
  platform: DevicePlatform,
  deviceId: string,
): Effect.fn.Return<{ settings: DeviceSettings; foregroundApp: DeviceForegroundApp | null }> {
  return platform === "ios"
    ? yield* readIos(ready, deviceId)
    : yield* readAndroid(ready.run, deviceId);
});

const quiet = <A, E>(effect: Effect.Effect<A, E>) =>
  effect.pipe(Effect.orElseSucceed((): A | undefined => undefined));

const readIos = Effect.fn("DeviceActions.readIos")(function* (
  ready: DeviceHostReady,
  udid: string,
) {
  const { run } = ready;
  const uiValue = (option: string) =>
    quiet(
      simctl(run, udid, ["ui", option], option).pipe(Effect.map((out) => out.trim().toLowerCase())),
    );
  const [appearance, contentSize, contrast, axStatus, appleLocale] = yield* Effect.all(
    [
      uiValue("appearance"),
      uiValue("content_size"),
      uiValue("increase_contrast"),
      quiet(axSettings(ready, udid, ["status"]).pipe(Effect.flatMap(decodeAxStatus))),
      quiet(
        run("xcrun", ["simctl", "spawn", udid, "defaults", "read", "-g", "AppleLocale"]).pipe(
          Effect.flatMap(ok("locale")),
          Effect.map((out) => out.trim()),
        ),
      ),
    ],
    { concurrency: 5 },
  );
  const onOff = (value: string | undefined) =>
    value === "on" ? true : value === "off" ? false : undefined;
  const cachedLocation = lastKnownLocations.get(udid);
  const normalizedLocale =
    appleLocale && appleLocale.length > 0 ? normalizeDeviceLocale(appleLocale).bcp47 : undefined;
  const settings: DeviceSettings = {
    ...(appearance === "light" || appearance === "dark" ? { appearance } : {}),
    ...(contentSize ? { textSize: textSizeFromIos(contentSize) } : {}),
    ...(contrast ? { increaseContrast: contrast === "enabled" } : {}),
    ...(normalizedLocale ? { locale: normalizedLocale } : {}),
    ...(cachedLocation !== undefined ? { location: cachedLocation } : {}),
    ...(axStatus
      ? {
          ...(onOff(axStatus["reduce-motion"]) === undefined
            ? {}
            : { reduceMotion: onOff(axStatus["reduce-motion"]) }),
          ...(onOff(axStatus["reduce-transparency"]) === undefined
            ? {}
            : { reduceTransparency: onOff(axStatus["reduce-transparency"]) }),
          ...(onOff(axStatus["show-borders"]) === undefined
            ? {}
            : { showBorders: onOff(axStatus["show-borders"]) }),
          ...(onOff(axStatus.voiceover) === undefined
            ? {}
            : { voiceOver: onOff(axStatus.voiceover) }),
          ...(axStatus["liquid-glass"] === "clear" || axStatus["liquid-glass"] === "tinted"
            ? { liquidGlass: axStatus["liquid-glass"] }
            : {}),
          ...(isColorFilter(axStatus["color-filter"])
            ? { colorFilter: axStatus["color-filter"] }
            : {}),
        }
      : {}),
  };
  return { settings, foregroundApp: null };
});

const isColorFilter = (value: unknown): value is DeviceSettings["colorFilter"] & string =>
  value === "none" ||
  value === "grayscale" ||
  value === "red-green" ||
  value === "green-red" ||
  value === "blue-yellow";

const readAndroid = Effect.fn("DeviceActions.readAndroid")(function* (run: Runner, serial: string) {
  const shell = (args: ReadonlyArray<string>) =>
    quiet(
      adb(run, serial, ["shell", ...args], args[0] ?? "shell").pipe(Effect.map((s) => s.trim())),
    );
  const [
    night,
    fontScale,
    animator,
    wifi,
    mobileData,
    airplaneMode,
    focus,
    wmSize,
    persistLocale,
    systemLocales,
    productLocale,
    amConfig,
    httpProxy,
    dns1,
    dns2,
    connectivityDump,
    reverseList,
    activeImeRaw,
    uidOut,
    hostProxyRaw,
  ] = yield* Effect.all(
    [
      shell(["cmd", "uimode", "night"]),
      shell(["settings", "get", "system", "font_scale"]),
      shell(["settings", "get", "global", "animator_duration_scale"]),
      shell(["settings", "get", "global", "wifi_on"]),
      shell(["settings", "get", "global", "mobile_data"]),
      shell(["settings", "get", "global", "airplane_mode_on"]),
      // API 36 dropped focus from `dumpsys window windows`; use the unfiltered dump.
      shell(["dumpsys", "window"]),
      shell(["wm", "size"]),
      shell(["getprop", "persist.sys.locale"]),
      shell(["settings", "get", "system", "system_locales"]),
      shell(["getprop", "ro.product.locale"]),
      shell(["am", "get-config"]),
      shell(["settings", "get", "global", "http_proxy"]),
      shell(["getprop", "net.dns1"]),
      shell(["getprop", "net.dns2"]),
      shell(["dumpsys", "connectivity"]),
      quiet(adb(run, serial, ["reverse", "--list"], "reverse").pipe(Effect.map((s) => s.trim()))),
      shell(["settings", "get", "secure", "default_input_method"]),
      shell(["id", "-u"]),
      Effect.promise(() => detectHostHttpProxy()).pipe(Effect.orElseSucceed(() => null)),
    ],
    { concurrency: 6 },
  );

  // Self-heal hijacked agent-device test IME whenever discovered during inspection.
  let activeIme = activeImeRaw && activeImeRaw !== "null" ? activeImeRaw : undefined;
  if (isAgentDeviceTestIme(activeIme)) {
    const restored = yield* restoreAndroidUserIme(run, serial);
    if (restored) activeIme = restored;
  }

  const scale = fontScale && fontScale !== "null" ? Number(fontScale) : Number.NaN;
  const focused = focus?.match(/m(?:CurrentFocus|FocusedApp)=\w+\{[^ ]+ u\d+ ([^/ ]+)\//);
  const orientation = parseAndroidOrientation(focus, isLandscapeNative(wmSize));

  const activeConfigLocale = parseAndroidActiveLocale(amConfig);
  const rawLocale =
    activeConfigLocale ??
    (persistLocale && persistLocale !== "null" ? persistLocale : undefined) ??
    (systemLocales && systemLocales !== "null" ? systemLocales.split(",")[0]?.trim() : undefined) ??
    (productLocale && productLocale !== "null" ? productLocale : undefined);
  const locale = rawLocale ? normalizeDeviceLocale(rawLocale).bcp47 : undefined;

  const network = parseAndroidNetworkDiagnostics({
    wifiOn: wifi,
    mobileData,
    airplaneMode,
    connectivityDump,
    httpProxy,
    hostProxyDetected: hostProxyRaw,
    dns1,
    dns2,
    reverseList,
  });

  let location = lastKnownLocations.get(serial);
  if (location === undefined) {
    const locationDump = yield* shell(["dumpsys", "location"]);
    const parsedLocation = parseAndroidLocation(locationDump);
    if (parsedLocation) location = parsedLocation;
  }

  const rootEnabled = uidOut === "0" ? true : uidOut ? false : undefined;

  const settings: DeviceSettings = {
    ...(night?.includes("yes")
      ? { appearance: "dark" }
      : night?.includes("no")
        ? { appearance: "light" }
        : {}),
    ...(Number.isFinite(scale) ? { textSize: textSizeFromAndroid(scale) } : {}),
    ...(animator !== undefined && animator !== "null"
      ? { reduceMotion: Number(animator) === 0 }
      : {}),
    ...(orientation ? { orientation } : {}),
    ...(locale ? { locale } : {}),
    ...(activeIme ? { activeIme } : {}),
    ...(rootEnabled !== undefined ? { rootEnabled } : {}),
    ...(network.networkEnabled !== undefined ? { networkEnabled: network.networkEnabled } : {}),
    networkDiagnostics: network.diagnostics,
    ...(location !== undefined ? { location } : {}),
  };
  return {
    settings,
    foregroundApp: focused ? { id: focused[1]! } : null,
  };
});
