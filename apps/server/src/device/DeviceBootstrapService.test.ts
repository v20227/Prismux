// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  applyProcessAndroidEnvironment,
  buildHiddenAndroidEmulatorArgs,
  calcWeightedBootstrapProgress,
  filterDeviceLogEntries,
  parseAndroidLogcat,
  parseEmulatorExtraArgs,
  parseSdkManagerProgressLine,
  persistDeviceScreenshotPng,
  readPersistedActiveImageVariant,
  readPersistedAvdLocale,
  readPersistedBootstrapSdkRoot,
  resolveDefaultAndroidSdkRoot,
  writePersistedBootstrapConfig,
  writePersistedBootstrapSdkRoot,
} from "./DeviceBootstrapService.ts";

describe("DeviceBootstrapService helpers", () => {
  it("persists and prioritizes custom bootstrap SDK root over ANDROID_HOME and defaults", async () => {
    const tmpBase = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prismux-dev-boot-"));
    try {
      expect(readPersistedBootstrapSdkRoot(tmpBase)).toBeNull();
      expect(
        resolveDefaultAndroidSdkRoot(
          { LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
          "win32",
          tmpBase,
        ),
      ).toBe(NodePath.join("C:\\Users\\Alice\\AppData\\Local", "Android", "Sdk"));

      expect(
        resolveDefaultAndroidSdkRoot(
          { ANDROID_HOME: "E:\\ExistingSdk", LOCALAPPDATA: "C:\\Users\\Alice\\AppData\\Local" },
          "win32",
          tmpBase,
        ),
      ).toBe("E:\\ExistingSdk");

      await writePersistedBootstrapSdkRoot(tmpBase, "D:\\Harbor\\04_Toolchain\\android-sdk");
      expect(readPersistedBootstrapSdkRoot(tmpBase)).toBe("D:\\Harbor\\04_Toolchain\\android-sdk");
      expect(
        resolveDefaultAndroidSdkRoot({ ANDROID_HOME: "E:\\ExistingSdk" }, "win32", tmpBase),
      ).toBe("D:\\Harbor\\04_Toolchain\\android-sdk");
    } finally {
      await NodeFSP.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it("parses Android logcat time format with level, tag, message, and substring filtering", () => {
    const raw = [
      "--------- beginning of main",
      "12-17 18:10:01.123 I/ActivityManager( 1234): Displayed com.example.app/.MainActivity",
      "12-17 18:10:02.456 E/ReactNativeJS( 5678): TypeError: undefined is not an object",
      "12-17 18:10:03.789 W/OkHttp( 5678): Retrying request",
    ].join("\n");

    const all = parseAndroidLogcat(raw);
    expect(all).toHaveLength(3);
    expect(all[0]).toEqual({
      timestamp: "12-17 18:10:01.123",
      level: "I",
      tag: "ActivityManager",
      message: "Displayed com.example.app/.MainActivity",
    });
    expect(all[1]?.level).toBe("E");
    expect(all[1]?.tag).toBe("ReactNativeJS");

    const filtered = parseAndroidLogcat(raw, "reactnative");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.message).toContain("TypeError");
  });

  it("hot-applies ANDROID_HOME, JAVA_HOME, and SERVE_EMU_FFMPEG into process.env", () => {
    const prevHome = process.env.ANDROID_HOME;
    const prevRoot = process.env.ANDROID_SDK_ROOT;
    const prevFfmpeg = process.env.SERVE_EMU_FFMPEG;
    const prevPath = process.env.PATH;
    try {
      applyProcessAndroidEnvironment("D:\\TestSdk", null, "D:\\Tools\\ffmpeg.exe", "win32");
      expect(process.env.ANDROID_HOME).toBe("D:\\TestSdk");
      expect(process.env.ANDROID_SDK_ROOT).toBe("D:\\TestSdk");
      expect(process.env.SERVE_EMU_FFMPEG).toBe("D:\\Tools\\ffmpeg.exe");
      expect(process.env.PATH).toContain(NodePath.win32.join("D:\\TestSdk", "platform-tools"));
    } finally {
      if (prevHome === undefined) delete process.env.ANDROID_HOME;
      else process.env.ANDROID_HOME = prevHome;
      if (prevRoot === undefined) delete process.env.ANDROID_SDK_ROOT;
      else process.env.ANDROID_SDK_ROOT = prevRoot;
      if (prevFfmpeg === undefined) delete process.env.SERVE_EMU_FFMPEG;
      else process.env.SERVE_EMU_FFMPEG = prevFfmpeg;
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    }
  });

  it("splits EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS while honoring single and double quotes", () => {
    expect(parseEmulatorExtraArgs(undefined)).toEqual([]);
    expect(parseEmulatorExtraArgs("")).toEqual([]);
    expect(
      parseEmulatorExtraArgs("-camera-front emulated -gpu \"swiftshader_indirect\" -prop 'a=b c'"),
    ).toEqual(["-camera-front", "emulated", "-gpu", "swiftshader_indirect", "-prop", "a=b c"]);
  });

  it("parses sdkmanager streaming progress lines and computes weighted overall progress", () => {
    expect(
      parseSdkManagerProgressLine("[=========                              ] 23% Downloading..."),
    ).toEqual({
      percent: 23,
      detail: "Downloading...",
    });
    expect(parseSdkManagerProgressLine("100% Unzipping system-images/android-35")).toMatchObject({
      percent: 100,
    });
    expect(parseSdkManagerProgressLine("random log line without percent")).toBeNull();

    const midSdkProgress = calcWeightedBootstrapProgress([
      { id: "hub", label: "", status: "done" },
      { id: "ffmpeg", label: "", status: "done" },
      { id: "java", label: "", status: "done" },
      { id: "cmdline-tools", label: "", status: "done" },
      { id: "sdk-packages", label: "", status: "running", progressPercent: 50 },
      { id: "avd", label: "", status: "pending" },
    ]);
    expect(midSdkProgress).toBeGreaterThan(55);
    expect(midSdkProgress).toBeLessThan(90);
  });

  it("omits -writable-system, selects host GPU on Windows, and honors explicit -gpu overrides", () => {
    const winArgs = buildHiddenAndroidEmulatorArgs({
      avdName: "prismux_pixel",
      port: 5554,
      platform: "win32",
    });
    expect(winArgs).not.toContain("-writable-system");
    expect(winArgs).toContain("-no-window");
    expect(winArgs).not.toContain("-change-locale");
    expect(winArgs.slice(winArgs.indexOf("-gpu"), winArgs.indexOf("-gpu") + 2)).toEqual([
      "-gpu",
      "host",
    ]);

    const linuxArgs = buildHiddenAndroidEmulatorArgs({
      avdName: "prismux_pixel",
      port: 5554,
      platform: "linux",
    });
    expect(linuxArgs.slice(linuxArgs.indexOf("-gpu"), linuxArgs.indexOf("-gpu") + 2)).toEqual([
      "-gpu",
      "auto",
    ]);

    const customGpuArgs = buildHiddenAndroidEmulatorArgs({
      avdName: "prismux_pixel",
      port: 5554,
      platform: "win32",
      extraArgsRaw: "-gpu swiftshader_indirect",
    });
    expect(customGpuArgs.filter((arg) => arg === "-gpu")).toHaveLength(1);
    expect(customGpuArgs).toContain("swiftshader_indirect");

    const localizedArgs = buildHiddenAndroidEmulatorArgs({
      avdName: "prismux_pixel_playstore",
      port: 5556,
      platform: "win32",
      changeLocale: { language: "zh", country: "CN", bcp47: "zh-CN" },
      httpProxy: "10.0.2.2:7890",
    });
    expect(localizedArgs).not.toContain("-writable-system");
    expect(localizedArgs).toContain("-change-language");
    expect(localizedArgs).toContain("zh");
    expect(localizedArgs).toContain("-change-country");
    expect(localizedArgs).toContain("CN");
    expect(localizedArgs).toContain("-change-locale");
    expect(localizedArgs).toContain("zh-CN");
    expect(localizedArgs).toContain("-http-proxy");
    expect(localizedArgs).toContain("10.0.2.2:7890");
  });

  it("filters Android log entries by minimum level and hides system/GMS noise unless explicitly targeted", () => {
    const entries = [
      { timestamp: "12-18 10:00:00.001", level: "I", tag: "GmsCore", message: "sync tick" },
      { timestamp: "12-18 10:00:00.002", level: "W", tag: "SurfaceFlinger", message: "frame skip" },
      { timestamp: "12-18 10:00:00.003", level: "D", tag: "DemoApp", message: "debug init" },
      { timestamp: "12-18 10:00:00.004", level: "W", tag: "DemoApp", message: "slow render" },
      { timestamp: "12-18 10:00:00.005", level: "E", tag: "DemoApp", message: "crash" },
    ];

    // Default hides GmsCore/SurfaceFlinger noise and keeps app logs
    expect(filterDeviceLogEntries(entries).map((e) => `${e.level}/${e.tag}`)).toEqual([
      "D/DemoApp",
      "W/DemoApp",
      "E/DemoApp",
    ]);

    // minLevel: "W" keeps W/E/F only
    expect(
      filterDeviceLogEntries(entries, { minLevel: "W" }).map((e) => `${e.level}/${e.tag}`),
    ).toEqual(["W/DemoApp", "E/DemoApp"]);

    // Explicit filter targeting a noise tag overrides noise suppression
    expect(
      filterDeviceLogEntries(entries, { explicitFilter: "GmsCore" }).map((e) => e.tag),
    ).toContain("GmsCore");

    // hideSystemNoise: false returns all entries
    expect(filterDeviceLogEntries(entries, { hideSystemNoise: false })).toHaveLength(5);
  });

  it("persists device screenshots as PNG files under baseDir/device/screenshots", async () => {
    const tmpBase = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prismux-shot-test-"));
    try {
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const saved = await persistDeviceScreenshotPng(png, "emulator-5554", tmpBase);
      expect(saved).toBeDefined();
      expect(saved).toContain(NodePath.join("device", "screenshots"));
      const bytes = await NodeFSP.readFile(saved!);
      expect(new Uint8Array(bytes)).toEqual(png);
    } finally {
      await NodeFSP.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it("persists activeImageVariant and per-AVD synced locale in bootstrap-config.json", async () => {
    const tmpBase = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "prismux-dev-variant-"));
    try {
      expect(readPersistedActiveImageVariant(tmpBase)).toBeNull();
      expect(readPersistedAvdLocale(tmpBase, "prismux_pixel")).toBeNull();
      await writePersistedBootstrapConfig(tmpBase, {
        activeImageVariant: "playstore",
        avdLocales: { prismux_pixel_playstore: "zh-CN" },
      });
      expect(readPersistedActiveImageVariant(tmpBase)).toBe("playstore");
      expect(readPersistedAvdLocale(tmpBase, "prismux_pixel_playstore")).toBe("zh-CN");
    } finally {
      await NodeFSP.rm(tmpBase, { recursive: true, force: true });
    }
  });
});
