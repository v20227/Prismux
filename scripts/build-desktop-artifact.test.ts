// @effect-diagnostics nodeBuiltinImport:off - Tests use Node's glob matcher to verify electron-builder exclusions.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { createPackageWithOptions, extractFile } from "@electron/asar";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  buildDesktopBundles,
  copyDesktopBuildArtifacts,
  DesktopBuildManifestRestoreError,
  BundleNotSelfContainedError,
  BuildCommandFailedError,
  parseWslRuntimeArchiveMembers,
  readWorkspaceConfig,
  createBuildConfig,
  DESKTOP_FILE_EXCLUSIONS,
  InvalidMacPasskeyRpDomainError,
  UnsupportedDesktopBuildArchitectureError,
  MacPasskeySigningConfigurationResolutionError,
  MissingMacPasskeyDomainConfigurationError,
  MissingMacPasskeyProvisioningProfileError,
  packWindowsServerAsar,
  preflightWindowsDesktopBuild,
  renderMacPasskeyEntitlements,
  resolveMacFileExclusions,
  resolveMacWebAuthnEntitlements,
  resolveMacPasskeySigningConfiguration,
  resolveMergedStageDependencies,
  resolveBuildOptions,
  stageWslRuntimeArchive,
  ancestorNodeModulesPaths,
  copyDirectoryPreservingSymlinks,
  LinuxPackagedAppMissingError,
  MacPackagedAppMissingError,
  validateLinuxPackagedPayload,
  validateMacPackagedPayload,
  validateWindowsPackagedPayload,
  verifyPackagedBundleIsSelfContained,
  verifyWindowsPackagedRuntime,
  WindowsPrimaryNativeProbeError,
  WindowsServerCompileCacheProbeError,
  WindowsDesktopBuildPrerequisitesMissingError,
  WindowsPackagedPayloadValidationError,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WINDOWS_SEVEN_ZIP_MIN_BYTES,
  WINDOWS_SQLITE_VEC_MIN_BYTES,
  PRISMUX_SQLITE_VEC_EXTRA_RESOURCES,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  findForbiddenPreinstalledOfficialPlugins,
  removeDirectoryWithRetry,
  PrismuxDaemonStagingError,
  stagePrismuxDaemon,
  stageSqliteVecNative,
  stageWindowsSevenZipTool,
  wslRuntimeArchiveStem,
} from "./build-desktop-artifact.ts";
import {
  ReleasePackageManifestError,
  releasePackageFiles,
} from "./update-release-package-versions.ts";
import * as HostProcess from "@prismux/core-shared/HostProcess";
import { symlinksSupported } from "@prismux/core-shared/testing/symlinks";

const encodeModuleUrl = Schema.encodeEffect(Schema.fromJsonString(Schema.String));
const decodePackageVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

// Keeps pnpm from auto-installing TypeScript, a types-only peer, into the app.

const makeLinuxCliArchiveFixture = Effect.fn("test.makeLinuxCliArchiveFixture")(function* (input: {
  readonly root: string;
  readonly stem: string;
  readonly extraMembers?: ReadonlyArray<string>;
  readonly omitMembers?: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const contentRoot = path.join(input.root, "content");
  const members = [
    `${input.stem}/prismux`,
    `${input.stem}/client/index.html`,
    `${input.stem}/node_modules/node-pty/package.json`,
    `${input.stem}/node_modules/node-pty/build/Release/pty.node`,
    ...(input.extraMembers ?? []),
  ].filter((member) => !(input.omitMembers ?? []).includes(member));
  for (const member of members) {
    const memberPath = path.join(contentRoot, member);
    yield* fs.makeDirectory(path.dirname(memberPath), { recursive: true });
    yield* fs.writeFileString(memberPath, member);
  }
  const archivePath = path.join(input.root, `${input.stem}.tar.gz`);
  const tar = yield* spawner.spawn(
    ChildProcess.make("tar", ["-czf", archivePath, "-C", contentRoot, "."], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    }),
  );
  assert.equal(Number(yield* tar.exitCode), 0);
  return archivePath;
});

function mockProcess(exitCode: number, stdout = "") {
  const encodedStdout = new TextEncoder().encode(stdout);
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: stdout ? Stream.make(encodedStdout) : Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

const WINDOWS_PAYLOAD_FIXTURE_VERSION = "1.2.3";

const makeWindowsPayloadFixture = Effect.fn("test.makeWindowsPayloadFixture")(function* (input: {
  readonly copyUnpackedNatives: boolean;
  readonly serverEntrySource?: string;
  readonly wslRuntime?: "valid" | "loose-server-tree" | "missing-pty" | "bad-digest";
  readonly targetArch?: "x64" | "arm64";
  readonly ptyPrebuildArch?: "x64" | "arm64";
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({
    prefix: "prismux-windows-payload-test-",
  });
  const sourceDir = path.join(tempDir, "server-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");
  yield* fs.writeFileString(nativePath, "MZ native-binary");

  const generatedAsarPath = path.join(tempDir, WINDOWS_SERVER_ASAR_RESOURCE);
  yield* packWindowsServerAsar({ sourceDir, asarPath: generatedAsarPath, arch: "x64" });

  const stageDistDir = path.join(tempDir, "dist");
  const packagedAppDir = path.join(stageDistDir, "win-unpacked");
  const resourcesDir = path.join(packagedAppDir, "resources");
  yield* fs.makeDirectory(path.join(resourcesDir, "resource-monitor"), { recursive: true });
  yield* fs.copyFile(generatedAsarPath, path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE));
  if (input.copyUnpackedNatives) {
    yield* fs.copy(
      `${generatedAsarPath}.unpacked`,
      path.join(resourcesDir, `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked`),
    );
  }
  yield* fs.writeFileString(
    path.join(resourcesDir, "resource-monitor/prismux-resource-monitor.exe"),
    "monitor",
  );
  const appExecutableName = "prismux.exe";
  yield* fs.writeFileString(path.join(packagedAppDir, appExecutableName), "electron");
  yield* fs.writeFileString(path.join(packagedAppDir, "chrome_crashpad_handler.exe"), "crashpad");

  if (input.wslRuntime !== undefined) {
    const stem = wslRuntimeArchiveStem(WINDOWS_PAYLOAD_FIXTURE_VERSION, input.targetArch ?? "x64");
    const sourceArchivePath =
      input.wslRuntime === "loose-server-tree"
        ? yield* makeLinuxCliArchiveFixture({
            root: path.join(tempDir, "wsl-runtime"),
            stem: "apps",
            omitMembers: ["apps/prismux", "apps/client/index.html"],
            extraMembers: ["apps/server/dist/bin.mjs", "node_modules/node-pty/package.json"],
          })
        : yield* makeLinuxCliArchiveFixture({
            root: path.join(tempDir, "wsl-runtime"),
            stem,
            ...(input.wslRuntime === "missing-pty" || input.ptyPrebuildArch !== undefined
              ? { omitMembers: [`${stem}/node_modules/node-pty/build/Release/pty.node`] }
              : {}),
            ...(input.ptyPrebuildArch !== undefined
              ? {
                  extraMembers: [
                    `${stem}/node_modules/node-pty/prebuilds/linux-${input.ptyPrebuildArch}/pty.node`,
                  ],
                }
              : {}),
          });
    const archivePath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_NAME);
    const hashPath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_HASH_NAME);
    yield* stageWslRuntimeArchive({ sourceArchivePath, archivePath, hashPath });
    if (input.wslRuntime === "bad-digest") {
      yield* fs.writeFileString(hashPath, `${"0".repeat(64)}\n`);
    }
  }

  return {
    stageDistDir,
    packagedAppDir,
    sourceDir,
    generatedAsarPath,
    appExecutableName,
  } as const;
});

const makePackagedAppFixture = Effect.fn("test.makePackagedAppFixture")(function* (input: {
  readonly serverEntrySource?: string;
  readonly resourcesPath?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-mac-payload-test-" });
  const sourceDir = path.join(tempDir, "app-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");

  const stageDistDir = path.join(tempDir, "dist");
  const resourcesDir = path.join(
    stageDistDir,
    input.resourcesPath ?? "mac-arm64/Prismux.app/Contents/Resources",
  );
  yield* fs.makeDirectory(resourcesDir, { recursive: true });
  yield* Effect.promise(() =>
    createPackageWithOptions(sourceDir, path.join(resourcesDir, "app.asar"), {}),
  );
  return { stageDistDir } as const;
});

it.layer(NodeServices.layer)("build-desktop-artifact", (it) => {
  it.effect("rejects overlapping builds from another process until restoration finishes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-concurrent-build-" });
      yield* fs.writeFileString(
        path.join(root, "package.json"),
        '{ "scripts": { "build:desktop": "node build.cjs" } }',
      );
      const original = '{ "version": "0.0.42", "private": true }\n';
      for (const relativePath of releasePackageFiles) {
        const filePath = path.join(root, relativePath);
        yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
        yield* fs.writeFileString(filePath, original);
      }
      yield* fs.writeFileString(
        path.join(root, "build.cjs"),
        `require("node:fs").writeFileSync("version.txt", require("./apps/server/package.json").version);`,
      );
      const restoring = yield* Deferred.make<void>();
      const resume = yield* Deferred.make<void>();
      const contenderPath = path.join(root, "contender.mjs");
      yield* fs.writeFileString(
        contenderPath,
        `import * as Effect from ${yield* encodeModuleUrl(import.meta.resolve("effect/Effect"))};
           import * as NodeServices from ${yield* encodeModuleUrl(import.meta.resolve("@effect/platform-node/NodeServices"))};
           import { buildDesktopBundles } from ${yield* encodeModuleUrl(import.meta.resolve("./build-desktop-artifact.ts"))};
           const result = await Effect.runPromise(buildDesktopBundles(process.argv[2], "0.0.44", false).pipe(
             Effect.as("success"), Effect.catch(error => Effect.succeed(error._tag)),
             Effect.scoped, Effect.provide(NodeServices.layer)));
           process.stdout.write(result);`,
      );
      const first = yield* Effect.forkChild(
        Effect.exit(buildDesktopBundles(root, "0.0.43", false)).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fs,
            writeFileString: (filePath, contents, options) =>
              filePath === path.join(root, releasePackageFiles[0]) && contents === original
                ? Deferred.succeed(restoring, undefined).pipe(
                    Effect.andThen(Deferred.await(resume)),
                    Effect.andThen(fs.writeFileString(filePath, contents, options)),
                  )
                : fs.writeFileString(filePath, contents, options),
          }),
        ),
      );
      yield* Deferred.await(restoring);
      yield* Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [contenderPath, root]),
        );
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [
            child.stdout.pipe(Stream.decodeText, Stream.mkString),
            child.stderr.pipe(Stream.decodeText, Stream.mkString),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        assert.equal(Number(exitCode), 0, stderr);
        assert.equal(stdout, "DesktopBuildAlreadyRunningError");
      }).pipe(Effect.ensuring(Deferred.succeed(resume, undefined)));
      const firstExit = yield* Fiber.join(first);
      assert.isTrue(Exit.isSuccess(firstExit));
      assert.equal(yield* fs.readFileString(path.join(root, "version.txt")), "0.0.43");
      for (const relativePath of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
      yield* buildDesktopBundles(root, "0.0.44", false);
      assert.equal(yield* fs.readFileString(path.join(root, "version.txt")), "0.0.44");
      for (const relativePath of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
    }),
  );

  it.effect("restores manifests and releases the checkout lock after interruption", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-interrupted-build-" });
      const original = '{ "version": "0.0.42", "private": true }\n';
      for (const relativePath of releasePackageFiles) {
        const filePath = path.join(root, relativePath);
        yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
        yield* fs.writeFileString(filePath, original);
      }
      const started = yield* Deferred.make<void>();
      const childStopped = yield* Deferred.make<{ lockExists: boolean; version: string }>();
      const build = yield* Effect.forkChild(
        buildDesktopBundles(root, "0.0.43", false).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.make(() =>
              Effect.acquireRelease(
                Effect.succeed({ ...mockProcess(0), exitCode: Effect.never }).pipe(
                  Effect.tap(() => Deferred.succeed(started, undefined)),
                ),
                () =>
                  Effect.gen(function* () {
                    const lockExists = yield* fs.exists(path.join(root, ".desktop-build.lock"));
                    const manifest = yield* decodePackageVersion(
                      yield* fs.readFileString(path.join(root, releasePackageFiles[0])),
                    );
                    yield* Deferred.succeed(childStopped, {
                      lockExists,
                      version: manifest.version,
                    });
                  }).pipe(Effect.orDie),
              ),
            ),
          ),
          Effect.scoped,
        ),
      );
      yield* Deferred.await(started);
      const aligned = yield* decodePackageVersion(
        yield* fs.readFileString(path.join(root, releasePackageFiles[0])),
      );
      assert.equal(aligned.version, "0.0.43");
      yield* Fiber.interrupt(build);
      assert.deepEqual(yield* Deferred.await(childStopped), {
        lockExists: true,
        version: "0.0.43",
      });
      assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
      for (const relativePath of releasePackageFiles) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
      yield* buildDesktopBundles(root, "0.0.44", false).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.succeed(mockProcess(0))),
        ),
      );
      assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
    }),
  );

  it.effect(
    "builds web, server and desktop with the resolved version, restores changed manifests and preserves edits to matching ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({
          prefix: "prismux-desktop-build-version-",
        });
        const packageJson = `{
          "name": "desktop-version-fixture",
          "version": "0.0.42",
          "scripts": { "build:desktop": "node build.cjs" }
        }`;
        yield* fs.writeFileString(path.join(root, "package.json"), packageJson);
        const version = "0.0.43-nightly.20260920.2018";
        const matchingPath = "packages/contracts/package.json";
        const originals = releasePackageFiles.map((relativePath, index) => ({
          relativePath,
          contents: `{ "version": "${relativePath === matchingPath ? version : `0.0.${index + 1}`}", "name": "${relativePath}" }\r\n`,
        }));
        const afterBuild = originals.map(({ relativePath, contents }) => ({
          relativePath,
          contents:
            relativePath === matchingPath
              ? `${JSON.stringify({ version, name: matchingPath, description: "edited during compilation" })}\n`
              : contents,
        }));
        for (const { relativePath, contents } of originals) {
          const filePath = path.join(root, relativePath);
          yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fs.writeFileString(filePath, contents);
        }
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          `require("node:fs").writeFileSync("version.txt", [
            process.env.APP_VERSION,
            require("./apps/web/package.json").version,
            require("./apps/server/package.json").version,
            require("./apps/desktop/package.json").version
          ].join("\\n"));
          const manifest = require("./${matchingPath}");
          manifest.description = "edited during compilation";
          require("node:fs").writeFileSync("${matchingPath}", JSON.stringify(manifest) + "\\n");`,
        );
        yield* buildDesktopBundles(root, version, false);
        assert.equal(
          yield* fs.readFileString(path.join(root, "version.txt")),
          [version, version, version, version].join("\n"),
        );
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
        yield* fs.writeFileString(path.join(root, "build.cjs"), "process.exit(1);");
        const failure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(failure, BuildCommandFailedError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        const invalidPath = releasePackageFiles[releasePackageFiles.length - 1]!;
        yield* fs.writeFileString(path.join(root, invalidPath), "invalid manifest");
        // A successful child would leave a marker if partial alignment accidentally starts it.
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          'require("node:fs").writeFileSync("unexpected-build.txt", "started");',
        );
        const alignmentFailure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(alignmentFailure, ReleasePackageManifestError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(
            yield* fs.readFileString(path.join(root, relativePath)),
            relativePath === invalidPath ? "invalid manifest" : contents,
          );
        }
        assert.isFalse(yield* fs.exists(path.join(root, "unexpected-build.txt")));
        assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
      }),
  );

  it.effect("reports a restore failure while still restoring the remaining manifests", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "prismux-manifest-restore-failure-",
      });
      yield* fs.writeFileString(
        path.join(root, "package.json"),
        `{
          "name": "restore-fixture", "scripts": { "build:desktop": "node build.cjs" }
        }`,
      );
      yield* fs.writeFileString(path.join(root, "build.cjs"), "process.exit(0);");
      const original = '{ "version": "0.0.42" }\n';
      for (const relativePath of releasePackageFiles) {
        const filePath = path.join(root, relativePath);
        yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
        yield* fs.writeFileString(filePath, original);
      }
      const failedPath = path.join(root, releasePackageFiles[0]);
      const writeFailure = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "writeFileString",
        pathOrDescriptor: failedPath,
      });
      const failure = yield* Effect.flip(buildDesktopBundles(root, "0.0.43", false)).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          writeFileString: (filePath, contents, options) =>
            filePath === failedPath && contents === original
              ? Effect.fail(writeFailure)
              : fs.writeFileString(filePath, contents, options),
        }),
      );
      assert.instanceOf(failure, DesktopBuildManifestRestoreError);
      assert.notEqual(yield* fs.readFileString(failedPath), original);
      for (const relativePath of releasePackageFiles.slice(1)) {
        assert.equal(yield* fs.readFileString(path.join(root, relativePath)), original);
      }
    }),
  );

  it.effect("omits update feeds for pull request preview builds", () =>
    Effect.gen(function* () {
      const preview = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33-pr.8182.1",
        false,
        false,
        undefined,
        undefined,
      );
      const release = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      const previewChannel = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.41-preview.20260912.1589",
        false,
        false,
        undefined,
        undefined,
      );

      assert.isNull(preview.publish);
      assert.isNull(previewChannel.publish);
      assert.deepStrictEqual(release.publish, [
        {
          provider: "github",
          owner: "Fish-under-sea",
          repo: "Prismux",
          releaseType: "release",
        },
      ]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "Fish-under-sea/Prismux" } }),
        ),
      ),
    ),
  );

  it.effect("names the Electron window class in the Linux desktop entry", () =>
    Effect.gen(function* () {
      const linux = yield* createBuildConfig(
        "linux",
        "AppImage",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      assert.nestedPropertyVal(linux, "linux.desktop.entry.StartupWMClass", "io.prismux.desktop");
    }),
  );

  it.effect(
    "uses unified Prismux-<version>-<platform>-<arch>.<ext> artifact names across win/mac/linux",
    () =>
      Effect.gen(function* () {
        const winConfig = yield* createBuildConfig(
          "win",
          "nsis",
          "1.0.0",
          false,
          false,
          undefined,
          undefined,
        );
        const macConfig = yield* createBuildConfig(
          "mac",
          "dmg",
          "1.0.0",
          false,
          false,
          undefined,
          undefined,
        );
        const linuxConfig = yield* createBuildConfig(
          "linux",
          "AppImage",
          "1.0.0",
          false,
          false,
          undefined,
          undefined,
        );

        assert.strictEqual(winConfig.artifactName, "Prismux-${version}-win-${arch}.${ext}");
        assert.strictEqual(macConfig.artifactName, "Prismux-${version}-mac-${arch}.${ext}");
        assert.strictEqual(linuxConfig.artifactName, "Prismux-${version}-linux-${arch}.${ext}");
        const linuxExtraFiles = (
          linuxConfig.linux as { extraFiles?: ReadonlyArray<{ from: string; to: string }> }
        ).extraFiles;
        assert.ok(
          Array.isArray(linuxExtraFiles) &&
            linuxExtraFiles.some(
              (item) =>
                item.from.endsWith("io.prismux.desktop.metainfo.xml") &&
                item.to === "usr/share/metainfo/io.prismux.desktop.metainfo.xml",
            ),
          "Linux buildConfig must embed AppStream metainfo into AppImage usr/share/metainfo/",
        );
      }),
  );

  it.effect("names updatable AppImages without a version and apart per channel", () =>
    Effect.gen(function* () {
      const appImageName = (version: string) =>
        createBuildConfig("linux", "AppImage", version, false, false, undefined, undefined).pipe(
          Effect.map((config) => (config.appImage as { artifactName: string }).artifactName),
        );

      const stable = yield* appImageName("0.0.37");
      const nightly = yield* appImageName("0.0.38-nightly.20261026.3740");

      assert.notInclude(stable, "${version}");
      assert.notInclude(nightly, "${version}");
      assert.notEqual(stable, nightly);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "Fish-under-sea/Prismux" } }),
        ),
      ),
    ),
  );

  it.effect(
    "omits unused Calendar and Camera TCC usage descriptions while preserving core permissions in macOS builds",
    () =>
      Effect.gen(function* () {
        for (const version of ["0.1.0", "0.1.1-nightly.20261019.1"]) {
          for (const signed of [false, true]) {
            const config = yield* createBuildConfig(
              "mac",
              "dmg",
              version,
              signed,
              false,
              undefined,
              undefined,
            );
            const mac = config.mac as { extendInfo: Record<string, unknown> };
            for (const removedKey of [
              "NSCalendarsUsageDescription",
              "NSCalendarsFullAccessUsageDescription",
              "NSCalendarsWriteOnlyAccessUsageDescription",
              "NSCameraUsageDescription",
            ]) {
              assert.isUndefined(
                mac.extendInfo[removedKey],
                `${version}, signed=${signed}: ${removedKey}`,
              );
            }
            for (const preservedKey of [
              "NSLocalNetworkUsageDescription",
              "NSScreenCaptureUsageDescription",
              "NSMicrophoneUsageDescription",
              "NSSpeechRecognitionUsageDescription",
            ]) {
              assert.isString(
                mac.extendInfo[preservedKey],
                `${version}, signed=${signed}: ${preservedKey}`,
              );
              assert.isNotEmpty(mac.extendInfo[preservedKey]);
            }
          }
        }
      }),
  );

  // pnpm writes "set this to true or false" placeholders into allowBuilds when a
  // tarball changes. pnpm ignores them, but the release build decode rejects them.
  it.effect("decodes the repo allowBuilds and every file: tarball it names exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { allowBuilds = {} } = yield* readWorkspaceConfig();
      const repoRoot = path.join(import.meta.dirname, "..");
      for (const key of Object.keys(allowBuilds)) {
        const tarball = key.split("@file:")[1]?.replace(/\(patch_hash=[a-f0-9]+\)$/, "");
        if (tarball === undefined) continue;
        assert.isTrue(
          yield* fs.exists(path.join(repoRoot, tarball)),
          `allowBuilds names a missing tarball: ${key}`,
        );
      }
    }),
  );

  it("stages only the externals of both bundles in merged packages and keeps @napi-rs/keyring out of desktop externals", () => {
    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "mac",
        serverDependencies: {
          "@anthropic-ai/claude-agent-sdk": "^0.3.170",
          "@ff-labs/fff-node": "0.9.4",
          "@napi-rs/keyring": "1.3.0",
          "@opencode-ai/sdk": "^1.3.15",
          "@pierre/diffs": "1.3.0",
          "node-pty": "1.1.0",
        },
        desktopDependencies: {
          "@napi-rs/keyring": "1.3.0",
          "playwright-core": "1.60.0",
        },
        arch: "arm64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@ff-labs/fff-node": "0.9.4",
        "@napi-rs/keyring": "1.3.0",
        "node-pty": "1.1.0",
        "playwright-core": "1.60.0",
        "@ff-labs/fff-bin-darwin-arm64": "0.9.4",
      },
    );

    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "linux",
        serverDependencies: { "@ff-labs/fff-node": "0.9.4", "node-pty": "1.1.0", effect: "4.0.0" },
        desktopDependencies: { "@crowecawcaw/xa11y": "0.13.0", "@napi-rs/keyring": "1.3.0" },
        arch: "x64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@crowecawcaw/xa11y": "0.13.0",
        "@ff-labs/fff-bin-linux-x64-gnu": "0.9.4",
        "@ff-labs/fff-bin-linux-x64-musl": "0.9.4",
      },
    );
  });

  it("drops the other architecture's Darwin prebuilds from single-architecture Mac builds", () => {
    const excludes = (arch: "arm64" | "x64" | "universal", file: string) =>
      resolveMacFileExclusions(arch).some((glob) => NodePath.matchesGlob(file, glob.slice(1)));
    const x64 = [
      "node_modules/node-pty/prebuilds/darwin-x64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-x64/node.napi.node",
    ];
    const arm64 = [
      "node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-arm64/node.napi.armv8.node",
    ];

    for (const file of x64) {
      assert.isTrue(excludes("arm64", file), file);
      assert.isFalse(excludes("x64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
    for (const file of arm64) {
      assert.isTrue(excludes("x64", file), file);
      assert.isFalse(excludes("arm64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
  });

  it.effect("unpacks target Windows natives while excluding the other architecture", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({
          prefix: "prismux-windows-architecture-test-",
        });
        const sourceDir = path.join(tempDir, "server");
        const nativeFiles = [
          "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-arm64/conpty/OpenConsole.exe",
          "node_modules/node-pty/third_party/conpty/1.0.0/win10-x64/OpenConsole.exe",
          "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-x64/pty.node",
          "node_modules/node-pty/prebuilds/linux-x64/pty.node",
        ];

        for (const nativeFile of nativeFiles) {
          const nativePath = path.join(sourceDir, nativeFile);
          yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
          yield* fs.writeFileString(nativePath, nativeFile.includes("linux") ? "\x7fELF" : "MZ");
        }

        const asarPath = path.join(tempDir, "server.asar");
        yield* packWindowsServerAsar({ sourceDir, asarPath, arch: "x64" });
        const unpackedRoot = `${asarPath}.unpacked`;

        assert.isTrue(
          yield* fs.exists(
            path.join(
              unpackedRoot,
              "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
            ),
          ),
        );
        assert.isTrue(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-x64/pty.node"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/linux-x64")),
        );
        assert.equal(
          extractFile(
            asarPath,
            path.join("node_modules", "node-pty", "prebuilds", "linux-x64", "pty.node"),
          ).toString(),
          "\x7fELF",
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-arm64")),
        );
        assert.isFalse(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64"),
          ),
        );
      }),
    ),
  );

  it.effect("reports missing Windows toolchain capabilities before building", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-windows-preflight-" });
        const pythonPath = path.join(tempDir, "python.exe");
        yield* fs.writeFileString(pythonPath, "python");
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as { readonly command: string };
            const fails =
              childProcess.command === "rustc" ||
              childProcess.command === "powershell.exe" ||
              childProcess.command === pythonPath;
            return Effect.succeed(mockProcess(fails ? 1 : 0));
          }),
        );
        const error = yield* preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              spawner,
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ env: { npm_config_python: pythonPath } }),
              ),
            ),
          ),
          Effect.flip,
        );

        assert.instanceOf(error, WindowsDesktopBuildPrerequisitesMissingError);
        assert.deepStrictEqual(error.missing, ["rust", "python", "msvc"]);
        assert.equal(error.rustTarget, "x86_64-pc-windows-msvc");
        assert.include(error.message, "Visual Studio Build Tools components");
      }),
    ),
  );

  it.effect("does not require MSVC when reusing a prebuilt Windows resource monitor", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-windows-preflight-" });
        const pythonPath = path.join(tempDir, "python.exe");
        yield* fs.writeFileString(pythonPath, "python");
        const commands: string[] = [];
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as { readonly command: string };
            commands.push(childProcess.command);
            return Effect.succeed(mockProcess(childProcess.command === "powershell.exe" ? 1 : 0));
          }),
        );

        yield* preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              spawner,
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: {
                    npm_config_python: pythonPath,
                    PRISMUX_DESKTOP_REUSE_RESOURCE_MONITOR: "true",
                  },
                }),
              ),
            ),
          ),
        );

        assert.notInclude(commands, "powershell.exe");
      }),
    ),
  );

  it.effect("rejects a PATH-discovered Python executable that is not Python 3", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-python2-preflight-" });
        const pythonPath = path.join(tempDir, "python");
        yield* fs.writeFileString(pythonPath, "python2");
        const spawner = Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make((command) => {
            const childProcess = command as unknown as {
              readonly command: string;
              readonly args: ReadonlyArray<string>;
            };
            if (childProcess.command === "python") {
              return Effect.succeed(mockProcess(0, `${pythonPath}\n`));
            }
            if (childProcess.command === pythonPath) {
              return Effect.succeed(mockProcess(1));
            }
            return Effect.succeed(mockProcess(0));
          }),
        );
        const error = yield* preflightWindowsDesktopBuild({
          arch: "x64",
          bundlesWslRuntime: false,
        }).pipe(
          Effect.provide(
            Layer.merge(
              spawner,
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: { PRISMUX_DESKTOP_REUSE_RESOURCE_MONITOR: "true" },
                }),
              ),
            ),
          ),
          Effect.flip,
        );

        assert.instanceOf(error, WindowsDesktopBuildPrerequisitesMissingError);
        assert.deepStrictEqual(error.missing, ["python"]);
      }),
    ),
  );

  // The fixture's prismux.exe is a text placeholder, not an executable. These
  // cases reach the native-load probe, so pin only that host-platform check to
  // Linux. Host-native paths and the real Windows tar/archive checks still run.
  it.effect("validates every ASAR-unpacked native in the packaged Windows payload", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const result = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        });

        const secondAsarPath = path.join(path.dirname(fixture.generatedAsarPath), "second.asar");
        yield* packWindowsServerAsar({
          sourceDir: fixture.sourceDir,
          asarPath: secondAsarPath,
          arch: "x64",
        });
        const [firstAsar, secondAsar] = yield* Effect.all([
          fs.readFile(fixture.generatedAsarPath),
          fs.readFile(secondAsarPath),
        ]);

        assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        assert.deepStrictEqual(result.unpackedFiles, ["node_modules/native/addon.node"]);
        assert.isBelow(result.fileCount, WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT);
        assert.deepStrictEqual(secondAsar, firstAsar);
      }),
    ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64", "arm64"] as const)(
    "accepts an embedded archive with the Linux %s node-pty prebuild",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch,
          });
          const result = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
            expectWslRuntime: true,
          });

          assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        }),
      ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64", "arm64"] as const)(
    "rejects a node-pty prebuild for the wrong architecture in a Linux %s archive",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch === "x64" ? "arm64" : "x64",
          });
          const error = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
            expectWslRuntime: true,
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "wsl-runtime-invalid");
        }),
      ),
  );

  it.effect("rejects an embedded archive built for a different release version", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "valid",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: "9.9.9",
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
      }),
    ),
  );

  it.effect("rejects a Windows package missing its expected WSL runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-missing");
      }),
    ),
  );

  it.effect("rejects an embedded archive without the Linux node-pty binary", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "missing-pty",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
        assert.deepStrictEqual(error.missingFiles, [
          `${wslRuntimeArchiveStem(WINDOWS_PAYLOAD_FIXTURE_VERSION, "x64")}/node_modules/node-pty/build/Release/pty.node`,
          `${wslRuntimeArchiveStem(WINDOWS_PAYLOAD_FIXTURE_VERSION, "x64")}/node_modules/node-pty/prebuilds/linux-x64/pty.node`,
        ]);
      }),
    ),
  );

  it.effect("rejects an emitted WSL archive whose sidecar digest does not match", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "bad-digest",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
      }),
    ),
  );

  it.effect("probes fff through the packaged Windows primary instead of helper executables", () => {
    const commands: Array<{
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly options: {
        readonly cwd?: string;
        readonly env?: Readonly<Record<string, string | undefined>>;
      };
    }> = [];
    const spawnerLayer = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        commands.push(command as unknown as (typeof commands)[number]);
        return Effect.succeed(mockProcess(0));
      }),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        });

        const primaryProbe = commands.find(
          (command) => command.options.env?.ELECTRON_RUN_AS_NODE === "1",
        );
        if (primaryProbe === undefined) return assert.fail("Windows primary probe was not spawned");

        assert.equal(
          primaryProbe.command,
          path.join(fixture.packagedAppDir, fixture.appExecutableName),
        );
        assert.deepStrictEqual(primaryProbe.args.slice(0, 3), [
          "--no-global-search-paths",
          "--input-type=module",
          "--eval",
        ]);
        assert.include(primaryProbe.args[3], "FileFinder.create");
        assert.equal(
          primaryProbe.args[4],
          path.join(
            fixture.packagedAppDir,
            "resources/server.asar/node_modules/@ff-labs/fff-node/dist/index.js",
          ),
        );
        assert.equal(primaryProbe.options.cwd, fixture.packagedAppDir);
        assert.equal(primaryProbe.options.env?.NODE_PATH, "");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          spawnerLayer,
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    );
  });

  it.effect("skips the primary native probe for cross-architecture Windows payloads", () => {
    const commands: Array<{
      readonly command: string;
      readonly options: {
        readonly env?: Readonly<Record<string, string | undefined>>;
      };
    }> = [];
    const spawnerLayer = Layer.succeed(
      ChildProcessSpawner.ChildProcessSpawner,
      ChildProcessSpawner.make((command) => {
        commands.push(command as unknown as (typeof commands)[number]);
        return Effect.succeed(mockProcess(0));
      }),
    );

    return Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "arm64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        });

        assert.isFalse(
          commands.some(
            (command) =>
              command.command === NodePath.join(fixture.packagedAppDir, fixture.appExecutableName),
          ),
        );
        assert.isTrue(
          commands.some(
            (command) =>
              command.command === process.execPath && command.options.env?.NODE_PATH === "",
          ),
        );
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          spawnerLayer,
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    );
  });

  it.effect("rejects a cross-architecture Windows payload without its primary executable", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const executablePath = path.join(fixture.packagedAppDir, fixture.appExecutableName);
        yield* fs.remove(executablePath);

        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "arm64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPrimaryNativeProbeError);
        assert.equal(error.executablePath, executablePath);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "win32"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    ),
  );

  it.effect("rejects a packaged sidecar whose ASAR-unpacked native is missing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: false });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "unpacked-native-missing");
        assert.deepStrictEqual(error.missingFiles, [
          "server.asar.unpacked/node_modules/native/addon.node",
        ]);
      }),
    ),
  );

  it.effect("rejects directories in place of packaged executable files", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const nativePath = path.join(
          fixture.packagedAppDir,
          "resources/server.asar.unpacked/node_modules/native/addon.node",
        );
        yield* fs.remove(nativePath);
        yield* fs.makeDirectory(nativePath);

        const nativeError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        }).pipe(Effect.flip);
        assert.instanceOf(nativeError, WindowsPackagedPayloadValidationError);
        assert.equal(nativeError.reason, "unpacked-native-missing");
        assert.deepStrictEqual(nativeError.missingFiles, [
          "server.asar.unpacked/node_modules/native/addon.node",
        ]);

        yield* fs.remove(nativePath, { recursive: true });
        yield* fs.writeFileString(nativePath, "native-binary");
        const resourceMonitorPath = path.join(
          fixture.packagedAppDir,
          "resources/resource-monitor/prismux-resource-monitor.exe",
        );
        yield* fs.remove(resourceMonitorPath);
        yield* fs.makeDirectory(resourceMonitorPath);

        const resourceMonitorError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        }).pipe(Effect.flip);
        assert.instanceOf(resourceMonitorError, WindowsPackagedPayloadValidationError);
        assert.equal(resourceMonitorError.reason, "resource-monitor-missing");
        assert.deepStrictEqual(resourceMonitorError.missingFiles, [
          "resource-monitor/prismux-resource-monitor.exe",
        ]);
      }),
    ),
  );

  it.effect("rejects a Windows payload that regresses above the file-count budget", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          fileLimit: 2,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "file-limit-exceeded");
        assert.isAbove(error.fileCount ?? 0, 2);
      }),
    ),
  );

  it.effect("rejects a Windows payload containing pre-baked server-compile-cache", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        yield* fs.makeDirectory(
          path.join(fixture.packagedAppDir, "resources", "server-compile-cache"),
          { recursive: true },
        );
        yield* fs.writeFileString(
          path.join(fixture.packagedAppDir, "resources", "server-compile-cache", "manifest.json"),
          "{}",
        );

        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "prebaked-compile-cache-forbidden");
      }),
    ),
  );

  it.effect(
    "runs cold and warm compile-cache boot probes when app.asar exists and fails on 0xFFFF7003",
    () => {
      const commands: Array<{
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly options: {
          readonly env?: Readonly<Record<string, string | undefined>>;
        };
      }> = [];
      let failWarmCli = false;
      const spawnerLayer = Layer.succeed(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          const cmd = command as unknown as (typeof commands)[number];
          commands.push(cmd);
          const isWarmCli =
            failWarmCli &&
            commands.filter(
              (entry) => entry.args[0] === "--require" && entry.args.at(-1) === "--version",
            ).length === 2;
          return Effect.succeed(mockProcess(isWarmCli ? 4294930435 : 0));
        }),
      );

      return Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
          yield* fs.writeFileString(
            path.join(fixture.packagedAppDir, "resources", "app.asar"),
            "app-asar-fixture",
          );

          yield* verifyWindowsPackagedRuntime({
            packagedAppDir: fixture.packagedAppDir,
            appExecutableName: fixture.appExecutableName,
            targetArch: "x64",
            verbose: false,
          });

          const cliProbes = commands.filter(
            (entry) => entry.args[0] === "--require" && entry.args.at(-1) === "--version",
          );
          const graphProbes = commands.filter((entry) =>
            entry.args[0]?.endsWith("probe-compile-cache.mjs"),
          );
          assert.equal(cliProbes.length, 2);
          assert.equal(graphProbes.length, 2);
          assert.equal(cliProbes[0]!.options.env?.ELECTRON_RUN_AS_NODE, "1");
          assert.include(cliProbes[0]!.args[1], "compileCache.cjs");

          commands.length = 0;
          failWarmCli = true;
          const error = yield* verifyWindowsPackagedRuntime({
            packagedAppDir: fixture.packagedAppDir,
            appExecutableName: fixture.appExecutableName,
            targetArch: "x64",
            verbose: false,
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsServerCompileCacheProbeError);
          assert.equal(error.phase, "warm-cli");
          assert.equal(error.exitCode, 4294930435);
        }),
      ).pipe(
        Effect.provide(
          Layer.mergeAll(
            spawnerLayer,
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(HostProcess.Architecture, "x64"),
          ),
        ),
      );
    },
  );

  it.effect("rejects a sidecar whose extracted server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          serverEntrySource: 'import "prismux-deliberately-missing-package";\n',
        });
        const error = yield* verifyPackagedBundleIsSelfContained({
          asarPath: path.join(fixture.packagedAppDir, "resources", WINDOWS_SERVER_ASAR_RESOURCE),
          verbose: false,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "prismux-deliberately-missing-package");
      }),
    ),
  );

  it.effect("rejects a macOS app whose packaged server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: 'import "prismux-deliberately-missing-package";\n',
        });
        const error = yield* validateMacPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "prismux-deliberately-missing-package");
      }),
    ),
  );

  it.effect("accepts a macOS app whose packaged server bundle resolves", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makePackagedAppFixture({});
        yield* validateMacPackagedPayload({ stageDistDir: fixture.stageDistDir });
      }),
    ),
  );

  it.effect("never runs an untrusted macOS bundle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const marker = path.join(yield* fs.makeTempDirectoryScoped(), "ran");
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n`,
        });
        yield* validateMacPackagedPayload({ stageDistDir: fixture.stageDistDir });
        assert.isFalse(yield* fs.exists(marker));
      }),
    ).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { PRISMUX_DESKTOP_UNTRUSTED_BUNDLE: "true" } }),
        ),
      ),
    ),
  );

  it.effect("rejects a macOS stage without a packaged app", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stageDistDir = yield* fs.makeTempDirectoryScoped({
          prefix: "prismux-mac-payload-test-",
        });
        const error = yield* validateMacPackagedPayload({ stageDistDir }).pipe(Effect.flip);

        assert.instanceOf(error, MacPackagedAppMissingError);
      }),
    ),
  );

  it.effect("rejects a macOS app without app.asar", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stageDistDir = yield* fs.makeTempDirectoryScoped({
          prefix: "prismux-mac-payload-test-",
        });
        yield* fs.makeDirectory(`${stageDistDir}/mac-arm64/Prismux.app/Contents/Resources`, {
          recursive: true,
        });
        const error = yield* validateMacPackagedPayload({ stageDistDir }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
      }),
    ),
  );

  it.effect("rejects a Linux app whose packaged server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const fixture = yield* makePackagedAppFixture({
          resourcesPath: "linux-arm64-unpacked/resources",
          serverEntrySource: 'import "prismux-deliberately-missing-package";\n',
        });
        const error = yield* validateLinuxPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.flip);
        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "prismux-deliberately-missing-package");

        const emptyStage = yield* fs.makeTempDirectoryScoped({
          prefix: "prismux-linux-payload-test-",
        });
        const missing = yield* validateLinuxPackagedPayload({ stageDistDir: emptyStage }).pipe(
          Effect.flip,
        );
        assert.instanceOf(missing, LinuxPackagedAppMissingError);
      }),
    ),
  );

  it.effect("leaves the bundle self-check of a cross-built payload to the verify job", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          serverEntrySource: 'import "prismux-deliberately-missing-package";\n',
        });
        yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "arm64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        });
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HostProcess.Platform, "linux"),
          Layer.succeed(HostProcess.Architecture, "x64"),
        ),
      ),
    ),
  );

  it("normalizes explicit macOS passkey RP domains and renders required entitlements without camera access", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      PRISMUX_APPLE_TEAM_ID: "ABC1234567",
      PRISMUX_MACOS_PROVISIONING_PROFILE: "/tmp/prismux.provisionprofile",
      PRISMUX_MACOS_PASSKEY_RP_DOMAINS: " Example.Local,passkey.example.test,example.local ",
    });
    const entitlements = renderMacPasskeyEntitlements(configuration, {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });

    assert.deepStrictEqual(configuration.rpDomains, ["example.local", "passkey.example.test"]);
    assert.include(entitlements, "<string>ABC1234567.io.prismux.desktop</string>");
    assert.include(entitlements, "<string>webcredentials:example.local</string>");
    assert.include(entitlements, "<string>webcredentials:passkey.example.test</string>");
    assert.include(entitlements, "<key>com.apple.security.cs.allow-jit</key>");
    assert.notInclude(entitlements, "com.apple.security.device.camera");
    assert.match(entitlements, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
    assert.notInclude(entitlements, "keychain-access-groups");
    assert.notInclude(entitlements, "com.apple.developer.web-browser.public-key-credential");
  });

  it("grants in-app browser passkey entitlements only when the provisioning profile does", () => {
    const configuration = { appId: "io.prismux.desktop", teamId: "ABC1234567" };
    const profile = (entitlements: string, outside = "") =>
      `0\x82\x1f\x9a\x06\t*\x86H<?xml version="1.0"?><plist version="1.0"><dict>${outside}<key>Entitlements</key><dict>${entitlements}</dict></dict></plist>\x00\x01`;
    const teamWildcardGroups = `<key>keychain-access-groups</key>
      <array>
        <string>ABC1234567.*</string>
        <string>com.apple.token</string>
      </array>`;

    assert.deepStrictEqual(resolveMacWebAuthnEntitlements(profile(""), configuration), {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile("<key>keychain-access-groups</key><array><string>OTHERTEAM1.*</string></array>"),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `<!-- ${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key><true/> -->
          <key>com.apple.developer.web-browser.public-key-credential</key><false/>`,
          teamWildcardGroups,
        ),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key>
          <true/>`,
        ),
        configuration,
      ),
      {
        touchIdKeychainAccessGroup: "ABC1234567.io.prismux.desktop.webauthn",
        browserPasskeys: true,
      },
    );

    const entitlements = renderMacPasskeyEntitlements(
      { ...configuration, rpDomains: ["clerk.example.com"], provisioningProfilePath: "" },
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}<key>com.apple.developer.web-browser.public-key-credential</key><true/>`,
        ),
        configuration,
      ),
    );
    assert.match(
      entitlements,
      /<key>keychain-access-groups<\/key>\s*<array>\s*<string>ABC1234567\.io\.prismux\.desktop\.webauthn<\/string>\s*<\/array>/u,
    );
    assert.match(
      entitlements,
      /<key>com\.apple\.developer\.web-browser\.public-key-credential<\/key>\s*<true\/>/u,
    );
  });

  it("rejects incomplete macOS passkey signing configuration", () => {
    const captureError = (env: Readonly<Record<string, string | undefined>>) => {
      try {
        resolveMacPasskeySigningConfiguration(env);
      } catch (error) {
        return error;
      }
      return assert.fail("Expected passkey signing configuration to fail.");
    };

    const missingProfileError = captureError({
      PRISMUX_APPLE_TEAM_ID: "ABC1234567",
      PRISMUX_MACOS_PASSKEY_RP_DOMAINS: "passkey.example.test",
    });
    assert.instanceOf(missingProfileError, MissingMacPasskeyProvisioningProfileError);
    assert.equal(
      missingProfileError.message,
      "PRISMUX_MACOS_PROVISIONING_PROFILE must point to an Associated Domains provisioning profile.",
    );

    const missingDomainsError = captureError({
      PRISMUX_APPLE_TEAM_ID: "ABC1234567",
      PRISMUX_MACOS_PROVISIONING_PROFILE: "/tmp/prismux.provisionprofile",
    });
    assert.instanceOf(missingDomainsError, MissingMacPasskeyDomainConfigurationError);

    const unsafeDomain =
      "https://domain-user:domain-secret@passkey.example.test/path?token=query-secret";
    const invalidDomainError = captureError({
      PRISMUX_APPLE_TEAM_ID: "ABC1234567",
      PRISMUX_MACOS_PROVISIONING_PROFILE: "/tmp/prismux.provisionprofile",
      PRISMUX_MACOS_PASSKEY_RP_DOMAINS: unsafeDomain,
    });
    assert.instanceOf(invalidDomainError, InvalidMacPasskeyRpDomainError);
    assert.equal(invalidDomainError.reason, "scheme-not-allowed");
    assert.equal(invalidDomainError.inputLength, unsafeDomain.length);
    assert.equal(invalidDomainError.message, "Invalid passkey RP domain (scheme-not-allowed).");
    assert.notProperty(invalidDomainError, "domain");
    assert.notProperty(invalidDomainError, "cause");
    const serializedInvalidDomainError = JSON.stringify(invalidDomainError);
    assert.notInclude(serializedInvalidDomainError, unsafeDomain);
    assert.notInclude(serializedInvalidDomainError, "domain-user");
    assert.notInclude(serializedInvalidDomainError, "domain-secret");
    assert.notInclude(serializedInvalidDomainError, "query-secret");
    assert.throws(
      () =>
        resolveMacPasskeySigningConfiguration({
          PRISMUX_APPLE_TEAM_ID: "ABC1234567",
          PRISMUX_MACOS_PROVISIONING_PROFILE: "/tmp/prismux.provisionprofile",
          PRISMUX_MACOS_PASSKEY_RP_DOMAINS: "passkey.example.test:8443",
        }),
      /Invalid passkey RP domain/u,
    );
  });

  it("wraps unknown passkey signing configuration defects without copying cause text", () => {
    const secret = "pk_test_do-not-retain";
    const cause = new Error(secret);
    const error = MacPasskeySigningConfigurationResolutionError.fromCause(cause);

    assert.instanceOf(error, MacPasskeySigningConfigurationResolutionError);
    assert.strictEqual(error.cause, cause);
    assert.equal(error.message, "Failed to resolve macOS passkey signing configuration.");
    assert.notInclude(error.message, secret);
  });

  it.effect("signs Windows builds with signtool on Windows and the jsign hook elsewhere", () =>
    Effect.gen(function* () {
      const signedWinConfig = (hostPlatform: string) =>
        createBuildConfig("win", "nsis", "1.2.3", true, false, undefined, undefined).pipe(
          Effect.map((config) => config.win as Record<string, unknown>),
          Effect.provideService(HostProcess.Platform, hostPlatform),
        );

      const onWindows = yield* signedWinConfig("win32");
      assert.equal(
        (onWindows.azureSignOptions as Record<string, unknown>).publisherName,
        "Prismux",
      );
      assert.notProperty(onWindows, "signtoolOptions");

      const onLinux = yield* signedWinConfig("linux");
      assert.notProperty(onLinux, "azureSignOptions");
      const signtoolOptions = onLinux.signtoolOptions as Record<string, unknown>;
      assert.match(signtoolOptions.sign as string, /scripts[\\/]lib[\\/]windows-jsign\.ts$/);
      assert.deepStrictEqual(signtoolOptions.signingHashAlgorithms, ["sha256"]);
      assert.deepStrictEqual(signtoolOptions.publisherName, ["Prismux"]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: "Prismux",
              AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
              AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME: "profile",
              AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "account",
            },
          }),
        ),
      ),
    ),
  );

  it("parses Windows bsdtar member listings with CRLF line endings", () => {
    assert.deepStrictEqual(
      parseWslRuntimeArchiveMembers(
        "./prismux-1.2.3-linux-x64/prismux\r\nprismux-1.2.3-linux-x64/client/\r\n",
      ),
      ["prismux-1.2.3-linux-x64/prismux", "prismux-1.2.3-linux-x64/client"],
    );
  });

  it.effect("stages the Linux CLI archive verbatim with its SHA-256 sidecar", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-wsl-runtime-stage-" });
        const sourceArchivePath = yield* makeLinuxCliArchiveFixture({
          root,
          stem: "prismux-1.2.3-linux-x64",
        });
        const stageAppDir = path.join(root, "app");
        const archivePath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE.from);
        const hashPath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE.from);

        yield* stageWslRuntimeArchive({ sourceArchivePath, archivePath, hashPath });

        const [source, staged] = yield* Effect.all([
          fs.readFile(sourceArchivePath),
          fs.readFile(archivePath),
        ]);
        assert.deepStrictEqual(staged, source);
        const hash = yield* fs.readFileString(hashPath);
        assert.equal(hash, `${NodeCrypto.createHash("sha256").update(source).digest("hex")}\n`);
      }),
    ),
  );

  it.effect("rejects universal builds on Linux and Windows before staging binaries", () =>
    Effect.gen(function* () {
      for (const platform of ["linux", "win"] as const) {
        const error = yield* Effect.flip(
          resolveBuildOptions({
            platform: Option.some(platform),
            target: Option.none(),
            arch: Option.some("universal"),
            buildVersion: Option.none(),
            outputDir: Option.none(),
            skipBuild: Option.none(),
            keepStage: Option.none(),
            signed: Option.none(),
            verbose: Option.none(),
            mockUpdates: Option.none(),
            mockUpdateServerPort: Option.none(),
            wslRuntime: Option.none(),
          }),
        );

        assert.instanceOf(error, UnsupportedDesktopBuildArchitectureError);
        assert.deepStrictEqual(error.supportedArchitectures, ["x64", "arm64"]);
      }
    }),
  );

  it.effect("preserves explicit false boolean flags over true env defaults", () =>
    Effect.gen(function* () {
      const resolved = yield* resolveBuildOptions({
        platform: Option.some("mac"),
        target: Option.none(),
        arch: Option.some("arm64"),
        buildVersion: Option.none(),
        outputDir: Option.some("release-test"),
        skipBuild: Option.some(false),
        keepStage: Option.some(false),
        signed: Option.some(false),
        verbose: Option.some(false),
        mockUpdates: Option.some(false),
        mockUpdateServerPort: Option.none(),
        wslRuntime: Option.none(),
      }).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({
              env: {
                PRISMUX_DESKTOP_SKIP_BUILD: "true",
                PRISMUX_DESKTOP_KEEP_STAGE: "true",
                PRISMUX_DESKTOP_SIGNED: "true",
                PRISMUX_DESKTOP_VERBOSE: "true",
                PRISMUX_DESKTOP_MOCK_UPDATES: "true",
              },
            }),
          ),
        ),
      );

      assert.equal(resolved.skipBuild, false);
      assert.equal(resolved.keepStage, false);
      assert.equal(resolved.signed, false);
      assert.equal(resolved.verbose, false);
      assert.equal(resolved.mockUpdates, false);
    }),
  );
});

it("keeps the prefix of a UNC path instead of going relative", () => {
  const paths = ancestorNodeModulesPaths("\\\\server\\share\\tmp\\app", "\\");
  for (const candidate of paths) {
    assert.ok(candidate.startsWith("\\\\server\\share"), candidate);
  }
  assert.deepStrictEqual(paths[0], "\\\\server\\share\\tmp\\node_modules");
});

it.effect.skipIf(!symlinksSupported)("rebases packaged links into the isolated tree", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-copy-symlinks-" });
    const source = path.join(root, "source");
    const destination = path.join(root, "destination");
    const packageDir = path.join(source, "node_modules/.pnpm/example@1/node_modules/example");
    const relativePackageLink = path.join(source, "node_modules/example-relative");
    const absolutePackageLink = path.join(source, "node_modules/example-absolute");

    yield* fs.makeDirectory(packageDir, { recursive: true });
    yield* fs.writeFileString(path.join(packageDir, "index.js"), "module.exports = true;\n");
    yield* fs.symlink(
      path.join(".pnpm", "example@1", "node_modules", "example"),
      relativePackageLink,
    );
    yield* fs.symlink(packageDir, absolutePackageLink);

    yield* copyDirectoryPreservingSymlinks(source, destination);

    const copiedPackage = path.join(
      destination,
      "node_modules/.pnpm/example@1/node_modules/example",
    );
    const resolvedCopiedPackage = yield* fs.realPath(copiedPackage);
    assert.equal(
      yield* fs.readLink(path.join(destination, "node_modules/example-relative")),
      copiedPackage,
    );
    assert.equal(
      yield* fs.readLink(path.join(destination, "node_modules/example-absolute")),
      copiedPackage,
    );
    assert.equal(
      yield* fs.realPath(path.join(destination, "node_modules/example-relative")),
      resolvedCopiedPackage,
    );
    assert.equal(
      yield* fs.realPath(path.join(destination, "node_modules/example-absolute")),
      resolvedCopiedPackage,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves packaged app directories from the dir target", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-dir-artifact-" });
    const stage = path.join(root, "stage");
    const output = path.join(root, "output");
    const app = path.join("mac-arm64", "Prismux.app", "Contents");
    yield* fs.makeDirectory(path.join(stage, app), { recursive: true });
    yield* fs.writeFileString(path.join(stage, app, "Info.plist"), "built-app");
    yield* fs.writeFileString(path.join(stage, "builder-debug.yml"), "debug");
    const copied = yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.include(copied, path.join(output, "mac-arm64"));
    assert.equal(yield* fs.readFileString(path.join(output, app, "Info.plist")), "built-app");
    assert.equal(yield* fs.readFileString(path.join(stage, app, "Info.plist")), "built-app");
    yield* fs.remove(path.join(stage, app, "Info.plist"));
    yield* fs.writeFileString(path.join(stage, app, "New.plist"), "rebuilt-app");
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.isFalse(yield* fs.exists(path.join(output, app, "Info.plist")));
    assert.equal(yield* fs.readFileString(path.join(output, app, "New.plist")), "rebuilt-app");
    const filesOnly = yield* copyDesktopBuildArtifacts(stage, path.join(root, "files-only"));
    assert.deepEqual(filesOnly, [path.join(root, "files-only", "builder-debug.yml")]);
    assert.isFalse(yield* fs.exists(path.join(root, "files-only", "mac-arm64")));
    yield* fs.remove(path.join(stage, "mac-arm64"), { recursive: true });
    yield* fs.writeFileString(path.join(stage, "mac-arm64"), "flattened");
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.equal(yield* fs.readFileString(path.join(output, "mac-arm64")), "flattened");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect.skipIf(!symlinksSupported)("preserves relative links when replacing dir artifacts", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-dir-artifact-links-" });
    const stage = path.join(root, "stage");
    const output = path.join(root, "output");
    const app = path.join("mac-arm64", "Prismux.app", "Contents");
    yield* fs.makeDirectory(path.join(stage, app), { recursive: true });
    yield* fs.writeFileString(path.join(stage, app, "Info.plist"), "built-app");
    yield* fs.symlink("Info.plist", path.join(stage, app, "Current"));
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.equal(yield* fs.readLink(path.join(output, app, "Current")), "Info.plist");
    assert.equal(yield* fs.readFileString(path.join(output, app, "Current")), "built-app");

    yield* fs.remove(path.join(stage, app, "Current"));
    yield* fs.writeFileString(path.join(stage, app, "New.plist"), "rebuilt-app");
    yield* fs.symlink("New.plist", path.join(stage, app, "Current"));
    yield* copyDesktopBuildArtifacts(stage, output, true);
    assert.equal(yield* fs.readLink(path.join(output, app, "Current")), "New.plist");
    assert.equal(yield* fs.readFileString(path.join(output, app, "Current")), "rebuilt-app");
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "stages verified 7za.exe with sibling 7z.dll + LGPL-2.1 license and fails closed on SHA-256 tamper",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-7za-stage-" });
      const sevenZipDir = path.join(root, "7-Zip");
      const targetDir = path.join(root, "tools");
      const licensesDir = path.join(root, "scripts", "licenses");
      yield* fs.makeDirectory(sevenZipDir, { recursive: true });
      yield* fs.makeDirectory(licensesDir, { recursive: true });
      const fakeExeBytes = new Uint8Array(WINDOWS_SEVEN_ZIP_MIN_BYTES + 1024).fill(0x5a);
      const fakeDllBytes = new Uint8Array(4096).fill(0x37);
      const fakeExe = path.join(sevenZipDir, "7z.exe");
      const fakeDll = path.join(sevenZipDir, "7z.dll");
      const fakeLicense = path.join(licensesDir, "7zip-LGPL-2.1.LICENSE");
      yield* fs.writeFile(fakeExe, fakeExeBytes);
      yield* fs.writeFile(fakeDll, fakeDllBytes);
      yield* fs.writeFileString(fakeLicense, "7-Zip GNU LGPL-2.1+ with unRAR restriction\n");

      const exeSha256 = NodeCrypto.createHash("sha256").update(fakeExeBytes).digest("hex");
      const dllSha256 = NodeCrypto.createHash("sha256").update(fakeDllBytes).digest("hex");

      // Unverified host binary without matching pinned SHA-256 must fail closed
      const unverifiedError = yield* stageWindowsSevenZipTool({
        repoRoot: root,
        arch: "x64",
        targetDir: path.join(root, "tools-unverified"),
        candidates: [fakeExe],
      }).pipe(Effect.flip);
      assert.equal(unverifiedError._tag, "WindowsSevenZipToolError");
      assert.equal(unverifiedError.reason, "sha256-mismatch");

      const staged = yield* stageWindowsSevenZipTool({
        repoRoot: root,
        arch: "x64",
        targetDir,
        candidates: [path.join(root, "missing-7za.exe"), fakeExe],
        expectedSha256: [exeSha256],
        expectedDllSha256: [dllSha256],
      });
      assert.equal(staged.sourcePath, fakeExe);
      assert.equal(staged.sha256, exeSha256);
      assert.isTrue(staged.bundledSiblingDll);
      assert.isTrue(yield* fs.exists(path.join(targetDir, "7za.exe")));
      assert.isTrue(yield* fs.exists(path.join(targetDir, "7z.dll")));
      assert.isTrue(yield* fs.exists(path.join(targetDir, "LICENSE-7zip-LGPL-2.1.txt")));

      const tinyExe = path.join(sevenZipDir, "tiny-7za.exe");
      yield* fs.writeFile(tinyExe, new Uint8Array(128));
      const tinyError = yield* stageWindowsSevenZipTool({
        repoRoot: root,
        arch: "x64",
        targetDir: path.join(root, "tools-tiny"),
        candidates: [tinyExe],
      }).pipe(Effect.flip);
      assert.equal(tinyError._tag, "WindowsSevenZipToolError");
      assert.equal(tinyError.reason, "invalid-size");
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("enforces zero preinstalled official plugins while allowing catalog metadata", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-plugin-zero-" });
    const catalogDir = path.join(root, "prismux-daemon", "catalog");
    yield* fs.makeDirectory(catalogDir, { recursive: true });
    yield* fs.writeFileString(path.join(catalogDir, "official.json"), '{"plugins":[]}');
    assert.deepEqual(yield* findForbiddenPreinstalledOfficialPlugins(root), []);

    yield* fs.makeDirectory(path.join(root, "prismux-daemon", "plugin-qq"), { recursive: true });
    yield* fs.writeFileString(path.join(root, "bundled.wb-plugin"), "archive");
    const violations = yield* findForbiddenPreinstalledOfficialPlugins(root);
    assert.sameMembers(violations, ["prismux-daemon/plugin-qq", "bundled.wb-plugin"]);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect("retries EBUSY/EPERM cleanup 3 times then degrades gracefully without failing", () =>
  Effect.gen(function* () {
    let attempts = 0;
    const result = yield* removeDirectoryWithRetry("/fake/locked-stage", {
      maxAttempts: 3,
      retryDelayMs: 0,
      removeFn: () =>
        Effect.suspend(() => {
          attempts += 1;
          const error = Object.assign(new Error("EBUSY: resource busy or locked"), {
            code: "EBUSY",
          });
          return Effect.fail(error);
        }),
    });
    assert.equal(attempts, 3);
    assert.isFalse(result.removed);
    assert.isTrue(result.deferred);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "stages vec0.dll into non-asar native/sqlite-vec and daemon node_modules, rejecting missing or undersized binaries",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-vec-stage-" });
      const sourcePkgDir = path.join(root, "sqlite-vec-windows-x64");
      const targetDir = path.join(root, "prod-resources", "native", "sqlite-vec");
      const daemonDepsDir = path.join(root, "prod-resources", "prismux-daemon-deps");
      yield* fs.makeDirectory(sourcePkgDir, { recursive: true });
      const fakeDllBytes = new Uint8Array(WINDOWS_SQLITE_VEC_MIN_BYTES + 1024).fill(0x56);
      const fakeDll = path.join(sourcePkgDir, "vec0.dll");
      const fakeDllSha256 = NodeCrypto.createHash("sha256").update(fakeDllBytes).digest("hex");
      yield* fs.writeFile(fakeDll, fakeDllBytes);
      yield* fs.writeFileString(
        path.join(sourcePkgDir, "package.json"),
        '{"name":"sqlite-vec-windows-x64","version":"0.1.9"}\n',
      );

      // Tampered/unpinned vec0.dll must fail closed
      const tamperedError = yield* stageSqliteVecNative({
        repoRoot: root,
        platform: "win",
        arch: "x64",
        targetDir: path.join(root, "target-tampered"),
        candidates: [fakeDll],
      }).pipe(Effect.flip);
      assert.equal(tamperedError._tag, "SqliteVecNativeToolError");
      assert.equal(tamperedError.reason, "sha256-mismatch");

      const staged = yield* stageSqliteVecNative({
        repoRoot: root,
        platform: "win",
        arch: "x64",
        targetDir,
        daemonDepsTargetDir: daemonDepsDir,
        candidates: [path.join(root, "missing-vec0.dll"), fakeDll],
        expectedSha256: [fakeDllSha256],
      });
      assert.equal(staged.sourcePath, fakeDll);
      assert.equal(staged.targetLibraryPath, path.join(targetDir, "vec0.dll"));
      assert.isTrue(yield* fs.exists(path.join(targetDir, "vec0.dll")));
      assert.isTrue(
        yield* fs.exists(path.join(daemonDepsDir, "sqlite-vec-windows-x64", "vec0.dll")),
      );

      // Undersized binary is rejected
      const tinyDll = path.join(sourcePkgDir, "tiny-vec0.dll");
      yield* fs.writeFile(tinyDll, new Uint8Array(64));
      const tinyError = yield* stageSqliteVecNative({
        repoRoot: root,
        platform: "win",
        arch: "x64",
        targetDir: path.join(root, "target-tiny"),
        candidates: [tinyDll],
      }).pipe(Effect.flip);
      assert.equal(tinyError._tag, "SqliteVecNativeToolError");
      assert.equal(tinyError.reason, "invalid-size");

      // Missing binary is rejected
      const missingError = yield* stageSqliteVecNative({
        repoRoot: root,
        platform: "win",
        arch: "x64",
        targetDir: path.join(root, "target-missing"),
        candidates: [path.join(root, "does-not-exist-vec0.dll")],
      }).pipe(Effect.flip);
      assert.equal(missingError._tag, "SqliteVecNativeToolError");
      assert.equal(missingError.reason, "missing");

      // createBuildConfig wires extraResources for native/sqlite-vec and excludes prod-resources/native from app.asar
      const winConfig = yield* createBuildConfig(
        "win",
        "nsis",
        "0.1.2-preview.2",
        false,
        false,
        undefined,
        undefined,
        false,
        "x64",
        true,
        true,
        true,
      );
      const extraResources = winConfig.extraResources as ReadonlyArray<{
        from: string;
        to: string;
      }>;
      assert.isTrue(
        extraResources.some(
          (entry) =>
            entry.from === PRISMUX_SQLITE_VEC_EXTRA_RESOURCES[0].from &&
            entry.to === PRISMUX_SQLITE_VEC_EXTRA_RESOURCES[0].to,
        ),
      );
      assert.isTrue(
        DESKTOP_FILE_EXCLUSIONS.some((glob) =>
          NodePath.matchesGlob(
            "apps/desktop/prod-resources/native/sqlite-vec/vec0.dll",
            glob.slice(1),
          ),
        ),
      );
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "stagePrismuxDaemon fails closed when the daemon build is missing and only warns when explicitly allowed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-daemon-stage-" });
      const targetDir = path.join(root, "prod-resources", "prismux-daemon");
      const depsTargetDir = path.join(root, "prod-resources", "prismux-daemon-deps");

      // Missing daemon build (no apps/daemon/dist/cli.js) must fail closed by default
      const missingError = yield* stagePrismuxDaemon({
        repoRoot: root,
        targetDir,
        depsTargetDir,
        appVersion: "0.0.0-test",
      }).pipe(Effect.flip);
      assert.instanceOf(missingError, PrismuxDaemonStagingError);
      assert.equal(missingError.reason, "daemon-build-missing");
      assert.isTrue(missingError.message.includes("PRISMUX_ALLOW_MISSING_DAEMON=1"));

      // Explicit opt-in preserves the old warn-and-skip partial-dev-build behavior
      const skipped = yield* stagePrismuxDaemon({
        repoRoot: root,
        targetDir,
        depsTargetDir,
        appVersion: "0.0.0-test",
        allowMissing: true,
      });
      assert.isFalse(skipped);
      assert.isFalse(yield* fs.exists(path.join(targetDir, "cli.js")));

      // Present daemon build stages cli.js + manifest
      const daemonDistDir = path.join(root, "apps", "daemon", "dist");
      yield* fs.makeDirectory(daemonDistDir, { recursive: true });
      yield* fs.writeFileString(path.join(daemonDistDir, "cli.js"), "// daemon entry\n");
      const staged = yield* stagePrismuxDaemon({
        repoRoot: root,
        targetDir,
        depsTargetDir,
        appVersion: "0.0.0-test",
      });
      assert.isTrue(staged);
      assert.isTrue(yield* fs.exists(path.join(targetDir, "cli.js")));
      assert.isTrue(yield* fs.exists(path.join(targetDir, "package.json")));
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "validateWindowsPackagedPayload rejects missing resources/native/sqlite-vec/vec0.dll when expectSqliteVec is true",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });

        const missingError = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectSqliteVec: true,
        }).pipe(Effect.flip);
        assert.instanceOf(missingError, WindowsPackagedPayloadValidationError);
        assert.equal(missingError.reason, "sqlite-vec-missing");

        const vecDir = path.join(fixture.packagedAppDir, "resources", "native", "sqlite-vec");
        yield* fs.makeDirectory(vecDir, { recursive: true });
        yield* fs.writeFile(
          path.join(vecDir, "vec0.dll"),
          new Uint8Array(WINDOWS_SQLITE_VEC_MIN_BYTES + 2048),
        );
        const validResult = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
          expectSqliteVec: true,
        });
        assert.equal(validResult.packagedAppDir, fixture.packagedAppDir);
      }),
    ).pipe(
      Effect.provide(NodeServices.layer),
      Effect.provideService(HostProcess.Platform, "linux"),
    ),
);

it.effect(
  "configures assisted Windows NSIS installer with bilingual desktop shortcut option and silent-update compatibility",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const winConfig = yield* createBuildConfig(
        "win",
        "nsis",
        "0.1.2-preview.4",
        false,
        false,
        undefined,
        undefined,
      );
      const nsis = winConfig.nsis as Record<string, unknown>;
      assert.equal(nsis.oneClick, false);
      assert.equal(nsis.perMachine, false);
      assert.equal(nsis.selectPerMachineByDefault, false);
      assert.equal(nsis.allowToChangeInstallationDirectory, true);
      assert.equal(nsis.createDesktopShortcut, true);
      assert.equal(nsis.createStartMenuShortcut, true);
      assert.equal(nsis.include, "apps/desktop/resources/installer.nsh");

      const installerNshPath = path.join(
        import.meta.dirname,
        "..",
        "apps",
        "desktop",
        "resources",
        "installer.nsh",
      );
      const rawBytes = yield* fs.readFile(installerNshPath);
      assert.isAtLeast(rawBytes.length, 3);
      assert.equal(rawBytes[0], 0xef, "installer.nsh must start with UTF-8 BOM byte 0 (0xEF)");
      assert.equal(rawBytes[1], 0xbb, "installer.nsh must start with UTF-8 BOM byte 1 (0xBB)");
      assert.equal(rawBytes[2], 0xbf, "installer.nsh must start with UTF-8 BOM byte 2 (0xBF)");
      const script = yield* fs.readFileString(installerNshPath);

      // Installer-only UI and variables stay guarded from BUILD_UNINSTALLER pass (-WX safe).
      assert.include(script, "!ifndef BUILD_UNINSTALLER");
      assert.include(script, "!macro customInit");
      assert.include(script, "!macro customPageAfterChangeDir");
      assert.include(script, "Page custom PrismuxOptionsPageCreate PrismuxOptionsPageLeave");

      // Bilingual / Chinese-English checkbox copy (checked by default, user can uncheck).
      assert.include(script, "创建桌面快捷方式");
      assert.include(script, "建立桌面捷徑");
      assert.include(script, "Create desktop shortcut");
      assert.include(script, 'StrCpy $PrismuxCreateDesktopShortcut "1"');
      assert.include(script, "${NSD_CreateCheckbox}");

      // Silent auto-updates (/S) & --updated skip the interactive page and respect existing desktop shortcut presence.
      assert.include(script, "${If} ${Silent}");
      assert.include(script, "${OrIf} ${isUpdated}");
      assert.include(script, "$PrismuxHadExistingInstall");
      assert.include(script, "$PrismuxHadExistingDesktopShortcut");
      assert.include(script, "$PrismuxUserTouchedDesktopShortcut");
      assert.include(script, "更新安装默认关闭桌面快捷方式创建");
      assert.include(script, "全新安装默认开启创建桌面快捷方式");

      // Fast-path fresh install & optimized uninstaller (single PowerShell prep + visible details + reboot fallback + optional opt-in data purge).
      assert.include(script, "Fresh install directory detected");
      assert.include(script, "ShowUninstDetails show");
      assert.include(script, "-Action uninstall-prep");
      assert.include(script, "Delete /REBOOTOK");
      assert.include(script, "!macro customUnInit");
      assert.include(script, "!macro customUnWelcomePage");
      assert.include(
        script,
        "UninstPage custom un.PrismuxUninstallOptionsPageCreate un.PrismuxUninstallOptionsPageLeave",
      );
      assert.include(script, 'StrCpy $PrismuxUninstPurgeData "0"');
      assert.include(script, "同时清除 Prismux 用户数据");
      assert.include(script, "MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2");

      // Default per-user install path resolves dynamically to $LOCALAPPDATA\Programs\Prismux (never hardcoded user or Program Files).
      assert.include(script, 'StrCpy $INSTDIR "$LOCALAPPDATA\\Programs\\${APP_FILENAME}"');
      assert.notInclude(script, "C:\\Users\\");

      // Unchecking strictly blocks addDesktopLink and cleans up only Prismux's own desktop .lnk.
      assert.include(script, "!undef isNoDesktopShortcut");
      assert.include(script, 'StrCmp "$PrismuxCreateDesktopShortcut" "0"');
      assert.include(script, 'WinShell::UninstShortcut "$newDesktopLink"');
      assert.include(script, 'Delete "$newDesktopLink"');
      assert.include(script, 'WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"');

      // M13 garble-free Unicode NSIS details console & UTF-16LE PowerShell log bridge.
      assert.include(script, "ShowInstDetails show");
      assert.include(script, "SetDetailsView show");
      assert.include(script, "SetDetailsPrint both");
      assert.include(script, "!macro PmxPrintUtf16Log");
      assert.include(script, "FileReadUTF16LE");
      assert.include(script, "[System.Text.Encoding]::Unicode");
      assert.notInclude(script, "nsExec::ExecToLog");

      // M13 close-check & Win32 Restart Manager (rstrtmgr.dll) lock governance:
      // - Never blindly skips $pp when Prismux.exe inside $INSTDIR spawned the updater.
      // - Discovers both ExecutablePath inside $INSTDIR\ and CommandLine referencing $INSTDIR\.
      // - Uses rstrtmgr.dll to pinpoint and clear lingering Prismux file locks across core files + ffmpeg.dll.
      // - Runs dual-stage lock drain inside customUnInstallCheck right before file extraction.
      assert.include(script, "!macro customCheckAppRunning");
      assert.include(script, "PRISMUX_SELF_PID");
      assert.include(script, "taskkill.exe");
      assert.include(script, "prismux-resource-monitor.exe");
      assert.include(script, "ffmpeg.dll");
      assert.include(script, "[IO.File]::Open(");
      assert.include(script, "rstrtmgr.dll");
      assert.include(script, "RmStartSession");
      assert.include(script, "RmRegisterResources");
      assert.include(script, "RmGetList");
      assert.include(script, "RmEndSession");
      assert.notInclude(script, "ProcessId -ne $pp");
      assert.notInclude(script, "ProcessId -ne $$pp");
      assert.include(script, "-not $$parentInside");
      const uninstallCheckIdx = script.indexOf("!macro customUnInstallCheck");
      assert.isAbove(uninstallCheckIdx, -1);
      assert.include(script.slice(uninstallCheckIdx), "-Action drain");
      assert.include(script.slice(uninstallCheckIdx), "-Action post-sweep");
      assert.include(script, "Get-PmxLockCandidates");
      assert.include(script, "vec0.dll");
      assert.include(script, "7za.exe");
      assert.include(script, "ReadWrite");
      assert.include(script, ".pmx-write-probe");
      assert.include(script, "Test-InsidePortableData");
      assert.include(script, 'RMDir /r "$INSTDIR\\resources\\resource-monitor"');
      assert.include(script, 'RMDir /r "$INSTDIR\\resources\\tools"');
      // Ensure PRISMUX_INSTALL_DIR is restored after customAppRunningMessages clears it.
      const restoreIdx = script.indexOf(
        "; Restore PRISMUX_INSTALL_DIR since customAppRunningMessages clears it on exit.",
      );
      assert.isAbove(restoreIdx, -1);

      // 64-bit Sysnative PowerShell resolution + PSModulePath sanitization + PEB CurrentDirectory lock clearance:
      // Prevents detached wslhost.exe / helper processes holding $INSTDIR\resources\prismux-daemon CWD handles
      // from causing NSIS CopyFiles (SHFileOperationW) to fail with 0x7C and pop up the retry dialog.
      assert.include(script, "!macro PmxResolvePowerShellPath");
      assert.include(
        script,
        "System::Call 'kernel32::SetEnvironmentVariable(t \"PSModulePath\", p 0)'",
      );
      assert.include(script, "$WINDIR\\Sysnative\\WindowsPowerShell\\v1.0\\powershell.exe");
      assert.include(script, "NtQueryInformationProcess");
      assert.include(script, "ReadProcessMemory");
      assert.include(script, "GetProcessCwd");
      assert.include(script, "Stop-PmxCwdHolders");
      assert.include(script, "Test-PathInsideInstDir");
      assert.include(script, "$$stubbornDirs");
      assert.include(script, "'wslrelay'");

      // Materialize pmx-lock-helper.ps1 and verify zero syntax errors under Windows PowerShell 5.1 on win32.
      const helperLines: string[] = [];
      let inHelper = false;
      for (const line of script.split(/\r?\n/)) {
        if (/^\s*FileOpen \$R9 "\$PLUGINSDIR\\pmx-lock-helper\.ps1" w/.test(line)) {
          inHelper = true;
          continue;
        }
        if (inHelper && /^\s*FileClose \$R9/.test(line)) {
          break;
        }
        const match = line.match(/FileWriteUTF16LE \$R9 `(.+)\$\\r\$\\n`/);
        if (inHelper && match?.[1] !== undefined) {
          helperLines.push(match[1].replace(/\$\$/g, "$"));
        }
      }
      assert.isAbove(helperLines.length, 200);
      if (process.platform === "win32") {
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "prismux-nsis-ps-" });
        const helperFile = NodePath.join(tempDir, "pmx-lock-helper.ps1");
        yield* fs.writeFile(
          helperFile,
          Buffer.from(`\ufeff${helperLines.join("\r\n")}`, "utf16le"),
        );
        const winPs = NodePath.join(
          process.env["SystemRoot"] ?? "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        );
        const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
        delete cleanEnv["PSModulePath"];
        const parsed = NodeChildProcess.spawnSync(
          winPs,
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            `$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile($env:PMX_PS_CHECK,[ref]$t,[ref]$e);if($e.Count -gt 0){$e|ForEach-Object{[Console]::Error.WriteLine($_.Extent.StartLineNumber.ToString()+':'+$_.Message)};exit 1}`,
          ],
          {
            cwd: NodeOS.tmpdir(),
            env: { ...cleanEnv, PMX_PS_CHECK: helperFile },
            encoding: "utf8",
          },
        );
        assert.equal(
          parsed.status,
          0,
          `pmx-lock-helper.ps1 failed Windows PowerShell 5.1 syntax check: ${parsed.stderr}`,
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
);
