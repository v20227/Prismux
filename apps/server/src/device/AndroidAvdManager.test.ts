// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { DEFAULT_ANDROID_AVD_NAME } from "@prismux/core-contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  cleanIncompleteSystemImageDir,
  cloneLocalAvd,
  defaultAvdNameForVariant,
  deleteLocalAvd,
  isAndroidSystemImageComplete,
  listInstalledAndroidImageVariants,
  listLocalAvds,
  normalizeProxyForAndroidEmulator,
  parseAvdConfigIni,
  PLAYSTORE_ANDROID_AVD_NAME,
  preferredAndroidSystemImage,
  renameLocalAvd,
  repairAvdConfigBeforeBoot,
  validateAvdName,
} from "./AndroidAvdManager.ts";

const tempDirs: Array<string> = [];

async function makeTempDir(prefix = "prismux-avd-test-"): Promise<string> {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("AndroidAvdManager", () => {
  it("validates AVD names and blocks traversal characters", () => {
    expect(validateAvdName(DEFAULT_ANDROID_AVD_NAME)).toBe(DEFAULT_ANDROID_AVD_NAME);
    expect(validateAvdName("pixel_playstore-35")).toBe("pixel_playstore-35");
    expect(() => validateAvdName("../evil")).toThrow();
    expect(() => validateAvdName("bad name with spaces")).toThrow();
    expect(() => validateAvdName("")).toThrow();
  });

  it("maps dual-track imageVariant cleanly between root (google_apis) and playstore", () => {
    expect(preferredAndroidSystemImage(35, "x64", "root")).toBe(
      "system-images;android-35;google_apis;x86_64",
    );
    expect(preferredAndroidSystemImage(35, "x64", "playstore")).toBe(
      "system-images;android-35;google_apis_playstore;x86_64",
    );
    expect(preferredAndroidSystemImage(35, "arm64", "playstore")).toBe(
      "system-images;android-35;google_apis_playstore;arm64-v8a",
    );
    expect(defaultAvdNameForVariant("root")).toBe(DEFAULT_ANDROID_AVD_NAME);
    expect(defaultAvdNameForVariant("playstore")).toBe(PLAYSTORE_ANDROID_AVD_NAME);
  });

  it("rejects incomplete .installer-only system images and cleans them safely", async () => {
    const sdkRoot = await makeTempDir("prismux-sdk-test-");
    const rootImage = "system-images;android-35;google_apis;x86_64";
    const playImage = "system-images;android-35;google_apis_playstore;x86_64";

    const rootDir = NodePath.join(sdkRoot, ...rootImage.split(";"));
    await NodeFSP.mkdir(rootDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(rootDir, "source.properties"), "Pkg.Revision=1\n");
    await NodeFSP.writeFile(NodePath.join(rootDir, "system.img"), "img");

    // Simulate an interrupted sdkmanager download leaving only .installer/
    const playDir = NodePath.join(sdkRoot, ...playImage.split(";"));
    await NodeFSP.mkdir(NodePath.join(playDir, ".installer"), { recursive: true });

    expect(isAndroidSystemImageComplete(sdkRoot, rootImage)).toBe(true);
    expect(isAndroidSystemImageComplete(sdkRoot, playImage)).toBe(false);
    expect(listInstalledAndroidImageVariants(sdkRoot, 35, "x64")).toEqual(["root"]);

    expect(await cleanIncompleteSystemImageDir(sdkRoot, rootImage)).toBe(false);
    expect(await cleanIncompleteSystemImageDir(sdkRoot, playImage)).toBe(true);
    expect(
      await NodeFSP.access(playDir).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
  });

  it("repairs under-provisioned legacy AVD configs before boot and uses host GPU on Windows", async () => {
    const linuxAvdDir = await makeTempDir("prismux-avd-repair-linux-");
    const linuxConfigPath = NodePath.join(linuxAvdDir, "config.ini");
    await NodeFSP.writeFile(
      linuxConfigPath,
      ["hw.ramSize=1536M", "vm.heapSize=128", "hw.gpu.enabled=no", "hw.keyboard=no"].join("\n"),
      "utf8",
    );

    expect(await repairAvdConfigBeforeBoot(linuxAvdDir, "linux")).toBe(true);
    const repairedLinux = await NodeFSP.readFile(linuxConfigPath, "utf8");
    expect(repairedLinux).toContain("hw.ramSize=4096");
    expect(repairedLinux).toContain("vm.heapSize=512");
    expect(repairedLinux).toContain("hw.gpu.enabled=yes");
    expect(repairedLinux).toContain("hw.gpu.mode=auto");
    expect(repairedLinux).toContain("hw.keyboard=yes");
    // Second run is a no-op once healthy
    expect(await repairAvdConfigBeforeBoot(linuxAvdDir, "linux")).toBe(false);

    // On Windows, upgrade legacy `hw.gpu.mode=auto` to `host` so headless `-no-window` avoids SwiftShader fallback
    const winAvdDir = await makeTempDir("prismux-avd-repair-win-");
    const winConfigPath = NodePath.join(winAvdDir, "config.ini");
    await NodeFSP.writeFile(
      winConfigPath,
      [
        "hw.ramSize=4096",
        "vm.heapSize=512",
        "hw.gpu.enabled=yes",
        "hw.gpu.mode=auto",
        "hw.keyboard=yes",
      ].join("\n"),
      "utf8",
    );
    expect(await repairAvdConfigBeforeBoot(winAvdDir, "win32")).toBe(true);
    const repairedWin = await NodeFSP.readFile(winConfigPath, "utf8");
    expect(repairedWin).toContain("hw.gpu.mode=host");
    expect(await repairAvdConfigBeforeBoot(winAvdDir, "win32")).toBe(false);
  });

  it("parses AVD config.ini into accurate root vs Play Store capability metadata", () => {
    const rootCfg = parseAvdConfigIni(
      [
        "image.sysdir.1=system-images/android-35/google_apis/x86_64/",
        "abi.type=x86_64",
        "hw.device.name=pixel_7",
        "PlayStore.enabled=false",
      ].join("\n"),
    );
    expect(rootCfg).toMatchObject({
      apiLevel: 35,
      imageTag: "google_apis",
      abi: "x86_64",
      deviceProfile: "pixel_7",
      supportsRoot: true,
      hasPlayStore: false,
    });

    const playCfg = parseAvdConfigIni(
      [
        "image.sysdir.1=system-images/android-35/google_apis_playstore/x86_64/",
        "PlayStore.enabled=true",
      ].join("\n"),
    );
    expect(playCfg.hasPlayStore).toBe(true);
    expect(playCfg.supportsRoot).toBe(false);
  });

  it("rewrites loopback host proxy addresses to Android emulator gateway 10.0.2.2", () => {
    expect(normalizeProxyForAndroidEmulator("http://127.0.0.1:7890/")).toBe("10.0.2.2:7890");
    expect(normalizeProxyForAndroidEmulator("localhost:10809")).toBe("10.0.2.2:10809");
    expect(normalizeProxyForAndroidEmulator("http://[::1]:8888")).toBe("10.0.2.2:8888");
    expect(normalizeProxyForAndroidEmulator("192.168.1.50:8080")).toBe("192.168.1.50:8080");
    expect(normalizeProxyForAndroidEmulator("")).toBeNull();
  });

  it("lists, clones, renames, and protects the global default prismux_pixel AVD on delete", async () => {
    const avdHome = await makeTempDir();
    const avdDir = NodePath.join(avdHome, `${DEFAULT_ANDROID_AVD_NAME}.avd`);
    await NodeFSP.mkdir(avdDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(avdHome, `${DEFAULT_ANDROID_AVD_NAME}.ini`),
      `avd.ini.encoding=UTF-8\npath=${avdDir}\npath.rel=avd/${DEFAULT_ANDROID_AVD_NAME}.avd\ntarget=android-35\n`,
      "utf8",
    );
    await NodeFSP.writeFile(
      NodePath.join(avdDir, "config.ini"),
      [
        `AvdId=${DEFAULT_ANDROID_AVD_NAME}`,
        `avd.ini.displayname=${DEFAULT_ANDROID_AVD_NAME}`,
        "image.sysdir.1=system-images/android-35/google_apis/x86_64/",
        "PlayStore.enabled=false",
      ].join("\n"),
      "utf8",
    );
    await NodeFSP.writeFile(NodePath.join(avdDir, "hardware-qemu.ini.lock"), "locked", "utf8");

    const listed = await listLocalAvds({ avdHome });
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      name: DEFAULT_ANDROID_AVD_NAME,
      isDefault: true,
      supportsRoot: true,
      hasPlayStore: false,
      apiLevel: 35,
    });

    const cloned = await cloneLocalAvd({
      sourceName: DEFAULT_ANDROID_AVD_NAME,
      newName: "prismux_exp_1",
      avdHome,
    });
    expect(cloned.name).toBe("prismux_exp_1");
    const clonedDir = NodePath.join(avdHome, "prismux_exp_1.avd");
    const clonedConfig = await NodeFSP.readFile(NodePath.join(clonedDir, "config.ini"), "utf8");
    expect(clonedConfig).toContain("AvdId=prismux_exp_1");
    expect(
      await NodeFSP.access(NodePath.join(clonedDir, "hardware-qemu.ini.lock")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);

    const renamed = await renameLocalAvd({
      sourceName: "prismux_exp_1",
      newName: "prismux_exp_2",
      avdHome,
    });
    expect(renamed.name).toBe("prismux_exp_2");

    // Deleting global default without explicit confirmation is refused
    await expect(
      deleteLocalAvd({ name: DEFAULT_ANDROID_AVD_NAME, confirmDefaultDelete: false, avdHome }),
    ).rejects.toThrow();

    // Deleting non-default succeeds immediately
    await deleteLocalAvd({ name: "prismux_exp_2", confirmDefaultDelete: false, avdHome });

    // Deleting default with confirmDefaultDelete=true succeeds
    await deleteLocalAvd({ name: DEFAULT_ANDROID_AVD_NAME, confirmDefaultDelete: true, avdHome });
    expect(await listLocalAvds({ avdHome })).toEqual([]);
  });
});
