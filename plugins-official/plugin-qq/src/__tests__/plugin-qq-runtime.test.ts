import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, test } from "node:test";
import {
  analyzeAndTrimXvfbPng,
  buildGitHubDownloadCandidates,
  buildLinuxNativeLaunchSpec,
  buildLinuxWorkdirGuardLines,
  buildNativeLinuxBashArgs,
  buildQqEnvironmentReport,
  buildWinIsolatedDeploymentProfile,
  buildWinIsolatedSandboxSpec,
  buildWinLocalLaunchSpec,
  buildWinStopNeroNetArgs,
  buildWslBashArgs,
  buildWslDependencyProbeScript,
  buildWslLaunchSpec,
  buildWslNeroNetMetadataScript,
  buildWslNeroNetStatusProbeScript,
  buildWslProvisionScript,
  buildWslStopNeroNetScript,
  buildWslTcpBridgeBashScript,
  buildWslWorkdirGuardLines,
  buildWslXvfbBlankScreenDiagScript,
  buildWslXvfbInteractScript,
  buildWslXvfbQrCaptureScript,
  decodeWslOutput,
  DEFAULT_QQ_MODE_SETTINGS,
  downloadFileAccelerated,
  downloadFileSwarm,
  execLinuxBashScript,
  execWslBashScript,
  extractExecErrorDetail,
  isLikelyEphemeralLoopbackWsUrl,
  isLiveLinuxNativeBlockedByTestGuard,
  isLiveWslBlockedByTestGuard,
  listWslDistros,
  manifest,
  NERONET_ATTRIBUTION,
  NERONET_RELEASE_ASSETS,
  NeroNetRuntimeManager,
  normalizeWslScript,
  OneBotWsBridge,
  parseRainbowConfigJson,
  parseSha256Sums,
  parseWslListVerbose,
  PLUGIN_QQ_USER_AGENT,
  PLUGIN_QQ_VERSION,
  pruneStaleWindowsInstallers,
  QqLogRingBuffer,
  QqPluginRuntime,
  QqRuntimeController,
  readNeroNetMetadataAndSecrets,
  redactSensitiveLogText,
  resolveNeutralWslCwd,
  resolveWinNodePathForNeroNet,
  shellQuotePosix,
  toWslMountPath,
  urlHasFileExtension,
  validateWslDistroName,
  validateWslUserName,
  WslWebUiProxy,
} from "../index.js";

describe("@prismux/plugin-qq tri-mode runtime & NeroNet compliance", () => {
  const tempDirs: string[] = [];
  function createTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "prismux-qq-runtime-test-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("declares settings-sidebar-footer QQBOT entry with dedicated plugin icon", () => {
    assert.equal(manifest.id, "qq");
    assert.equal(manifest.icon, "assets/icon.png");
    assert.equal(manifest.modelVisible, false);
    assert.deepEqual(manifest.settingsEntry, {
      slot: "settings-sidebar-footer",
      title: "QQBOT",
      subtitle: "三模式 OneBot v11 秘书与群聊桥接",
      icon: "plugin-icon",
      routeSlug: "qq",
      statusRoute: "/v1/plugins/runtime/qq/status",
    });
    const iconFile = resolve(import.meta.dirname, "..", "..", "assets", "icon.png");
    assert.equal(existsSync(iconFile), true, "plugin-qq assets/icon.png must exist");
  });

  test("builds accurate Mode 1 (win-local), Mode 2 (win-isolated sandbox), and Mode 3 (wsl-linux) launch specs", () => {
    const mode1 = buildWinLocalLaunchSpec({
      neronetWinDir: "C:\\Users\\Test\\.prismux\\plugins\\qq\\runtimes\\neronet\\win-x64-2.1.1",
      nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
      botPid: 4321,
      adminPid: 1234,
    });
    assert.equal(mode1.executable, "powershell.exe");
    assert.ok(mode1.args.includes("-BotPid"));
    assert.ok(mode1.args.includes("4321"));
    assert.ok(mode1.args.includes("-AdminPid"));
    assert.ok(mode1.args.includes("1234"));

    const sandbox = buildWinIsolatedSandboxSpec({
      pluginRuntimeDataDir: "C:\\Users\\Test\\.prismux\\plugins\\qq\\runtime-data",
      qqExecutable: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      excludedPersonalPids: [1111, 2222, 1111],
      baseEnv: { PATH: "C:\\Windows\\System32", USERPROFILE: "C:\\Users\\RealUser" },
    });
    assert.deepEqual(sandbox.excludedPersonalPids, [1111, 2222]);
    assert.notEqual(sandbox.env["USERPROFILE"], "C:\\Users\\RealUser");
    assert.equal(sandbox.env["USERPROFILE"], sandbox.userProfileDir);
    assert.equal(sandbox.env["APPDATA"], sandbox.appDataDir);
    assert.equal(sandbox.env["LOCALAPPDATA"], sandbox.localAppDataDir);
    assert.equal(sandbox.env["PRISMUX_QQ_ISOLATED"], "1");
    assert.equal(sandbox.wsPort, 3011);

    const wslSpec = buildWslLaunchSpec({
      distro: "Ubuntu-24.04",
      display: ":99",
      statusPort: 5120,
      wsPort: 3021,
      httpPort: 3020,
    });
    assert.equal(wslSpec.distro, "Ubuntu-24.04");
    assert.match(wslSpec.script, /Xvfb :99/);
    assert.match(wslSpec.script, /NERONET_ONEBOT_WS_PORT=3021/);
    assert.equal(toWslMountPath("D:\\Fish-code\\test.tar.gz"), "/mnt/d/Fish-code/test.tar.gz");
  });

  test("decodes UTF-16LE wsl -l -v output and filters out Docker helper distros", () => {
    const rawText = [
      "  NAME                   STATE           VERSION",
      "* Ubuntu-24.04           Running         2",
      "  docker-desktop         Running         2",
      "  docker-desktop-data    Stopped         2",
      "  Debian                 Stopped         2",
    ].join("\r\n");
    const utf16Buf = Buffer.from(`\uFEFF${rawText}`, "utf16le");
    const decoded = decodeWslOutput(utf16Buf);
    const distros = parseWslListVerbose(decoded);
    assert.equal(distros.length, 2);
    assert.deepEqual(distros[0], {
      name: "Ubuntu-24.04",
      state: "Running",
      version: 2,
      isDefault: true,
    });
    assert.deepEqual(distros[1], {
      name: "Debian",
      state: "Stopped",
      version: 2,
      isDefault: false,
    });
  });

  test("redacts tokens and secrets in log ring buffer and enforces PolyForm license gate before runtime install", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-rt-"));
    tempDirs.push(dir);

    const logs = new QqLogRingBuffer(50);
    const entry = logs.push(
      "info",
      "onebot",
      'Connecting with Authorization: Bearer super_secret_token_999 and access_token="abc123456"',
    );
    assert.ok(!entry.message.includes("super_secret_token_999"));
    assert.ok(!entry.message.includes("abc123456"));
    assert.match(redactSensitiveLogText("password=mysecret"), /\[REDACTED\]/);

    const controller = new QqRuntimeController({ pluginDataDir: dir });
    try {
      assert.equal(
        controller.getSnapshot().attribution.projectName,
        NERONET_ATTRIBUTION.projectName,
      );
      assert.equal(controller.getSnapshot().settings.licenseAccepted, false);
      await assert.rejects(
        () => controller.startMode("win-local"),
        /PolyForm Noncommercial License 1\.0\.0/,
      );
      controller.acceptLicense(true);
      assert.equal(controller.getSnapshot().settings.licenseAccepted, true);
    } finally {
      await controller.dispose();
    }
  });

  test("verifies SHA256SUMS.txt integrity and blocks tampered NeroNet archives", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-sha-"));
    tempDirs.push(dir);

    const payload = Buffer.from("mock-neronet-linux-archive-content-0123456789".repeat(40), "utf8");
    const validSha = createHash("sha256").update(payload).digest("hex");
    const badSha = "0".repeat(64);
    let serveTampered = false;

    const server = http.createServer((req, res) => {
      if (req.url === "/SHA256SUMS.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`${serveTampered ? badSha : validSha}  NeroNet-2.1.1-linux-x64.tar.gz\n`);
        return;
      }
      if (req.url === "/NeroNet-2.1.1-linux-x64.tar.gz") {
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(payload.byteLength),
        });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const sums = parseSha256Sums(`${validSha} *NeroNet-2.1.1-linux-x64.tar.gz\n`);
      assert.equal(sums.get("NeroNet-2.1.1-linux-x64.tar.gz"), validSha);

      const manager = new NeroNetRuntimeManager(dir, new QqLogRingBuffer(50));

      // 1. Tampered digest must be rejected cleanly
      serveTampered = true;
      await assert.rejects(
        () =>
          manager.installPlatformRuntime("linux-x64", {
            skipExtract: true,
            assetOverride: {
              downloadUrl: `${baseUrl}/NeroNet-2.1.1-linux-x64.tar.gz`,
              checksumsUrl: `${baseUrl}/SHA256SUMS.txt`,
            },
          }),
        /SHA-256 校验失败/,
      );
      assert.equal(manager.isLinuxTarballCached(), false);

      // 2. Valid digest passes and caches archive; cleanupConsumedArchive removes archive & empty downloads dir
      serveTampered = false;
      const installed = await manager.installPlatformRuntime("linux-x64", {
        skipExtract: true,
        assetOverride: {
          downloadUrl: `${baseUrl}/NeroNet-2.1.1-linux-x64.tar.gz`,
          checksumsUrl: `${baseUrl}/SHA256SUMS.txt`,
        },
      });
      assert.equal(installed.sha256, validSha);
      assert.equal(manager.isLinuxTarballCached(), true);
      manager.cleanupConsumedArchive(installed.archivePath);
      assert.equal(manager.isLinuxTarballCached(), false);
    } finally {
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  });

  test("parses upstream QQ rainbow metadata and generates idempotent WSL provisioning script", () => {
    const parsed = parseRainbowConfigJson(
      'var params = {"ntVersion":"9.9.17","ntDownloadX64Url":"https://dldir1.qq.com/qqfile/qq/QQNT/Windows/QQ.exe"};',
    );
    assert.equal(parsed?.["ntVersion"], "9.9.17");
    assert.equal(
      parsed?.["ntDownloadX64Url"],
      "https://dldir1.qq.com/qqfile/qq/QQNT/Windows/QQ.exe",
    );

    const script = buildWslProvisionScript({
      wslNeroNetTarballPath: "/mnt/c/Users/Test/neronet.tar.gz",
      linuxQqDebUrl: "https://dldir1.qq.com/qqfile/qq/QQNT/Linux/QQ.deb",
      installXvfb: true,
      installLinuxQq: true,
      installNeroNet: true,
    });
    assert.match(script, /set -eu/);
    assert.match(script, /Refusing unsafe HOME directory/);
    assert.match(script, /Refusing unsafe WORKDIR/);
    assert.match(script, /Refusing symlink WORKDIR/);
    assert.match(script, /\$\{WORKDIR:\?\}\/neronet\.staging/);
    assert.match(script, /xvfb imagemagick/);
    assert.match(script, /linuxqq\.deb/);
    assert.match(script, /tar -xzf '\/mnt\/c\/Users\/Test\/neronet\.tar\.gz'/);
    assert.ok(
      script.indexOf("tar -xzf '/mnt/c/Users/Test/neronet.tar.gz'") <
        script.indexOf("apt-get update"),
      "user-space NeroNet extraction must run before privileged apt-get",
    );
  });

  test("builds safe --exec stdin WSL commands, POSIX-quotes special paths, and enforces non-root WORKDIR guards", () => {
    // 1. WSL invocation args must use --exec + bash -l -s (never `--` + `bash -lc`)
    const defaultArgs = buildWslBashArgs({ distro: "Ubuntu-24.04" });
    assert.deepEqual(defaultArgs, ["-d", "Ubuntu-24.04", "--exec", "bash", "-l", "-s"]);
    assert.ok(
      !defaultArgs.includes("--"),
      "must never use `--` which triggers outer-shell double expansion",
    );
    assert.ok(
      !defaultArgs.includes("-lc"),
      "must pipe script via stdin (`-s`) instead of argv `-lc`",
    );

    const rootArgs = buildWslBashArgs({ distro: "Ubuntu-24.04", user: "root" });
    assert.deepEqual(rootArgs, ["-d", "Ubuntu-24.04", "-u", "root", "--exec", "bash", "-l", "-s"]);

    const nonLoginArgs = buildWslBashArgs({ distro: "Debian", login: false });
    assert.deepEqual(nonLoginArgs, ["-d", "Debian", "--exec", "bash", "-s"]);

    // Rejects invalid distro / username inputs
    assert.throws(() => validateWslDistroName("   "));
    assert.throws(() => validateWslDistroName("--exec"));
    assert.throws(() => validateWslDistroName("Ubuntu\nrm -rf /"));
    assert.throws(() => validateWslUserName("-root"));
    assert.throws(() => validateWslUserName("root;id"));

    // 2. POSIX quoting preserves spaces, apostrophes, quotes, and shell metacharacters literally
    const trickyPath = `/mnt/c/Users/O'Brien/My "QQ" $HOME/\`id\`/neronet.tar.gz`;
    const quoted = shellQuotePosix(trickyPath);
    assert.equal(quoted, `'/mnt/c/Users/O'\\''Brien/My "QQ" $HOME/\`id\`/neronet.tar.gz'`);
    assert.throws(() => shellQuotePosix("bad\0path"));

    assert.equal(normalizeWslScript("echo a\r\necho b\r"), "echo a\necho b\n");
    assert.equal(normalizeWslScript("echo ok"), "echo ok\n");

    // 3. Provision script safely quotes tricky paths and uses ${WORKDIR:?} on every destructive/mkdir path
    const script = buildWslProvisionScript({
      wslNeroNetTarballPath: trickyPath,
      linuxQqDebUrl: "https://example.com/QQ's Test/linuxqq.deb",
      installXvfb: true,
      installLinuxQq: true,
      installNeroNet: true,
    });
    assert.ok(script.includes(`tar -xzf ${quoted} -C "\${WORKDIR:?}/neronet.staging"`));
    assert.ok(
      script.includes(
        `curl -fL --retry 2 --connect-timeout 20 'https://example.com/QQ'\\''s Test/linuxqq.deb' -o "$DEB_TARGET"`,
      ),
    );
    assert.ok(
      script.includes(
        'if [ -z "${WORKDIR:-}" ] || [ "$WORKDIR" = "/" ] || [ "$WORKDIR" = "/.prismux-qq-wsl" ]; then',
      ),
    );
    assert.ok(script.includes("/*/.prismux-qq-wsl) ;;"));
    assert.ok(
      !script.includes('rm -rf "$WORKDIR/'),
      "rm -rf must always use ${WORKDIR:?} defense-in-depth",
    );
    assert.ok(
      !script.includes('mkdir -p "$WORKDIR/'),
      "mkdir -p must always use ${WORKDIR:?} defense-in-depth",
    );

    // 4. Launch, probe, and QR capture scripts also have valid multi-line syntax & guards
    const launchSpec = buildWslLaunchSpec({ distro: "Ubuntu-24.04", display: ":99" });
    assert.ok(launchSpec.script.includes("Refusing unsafe HOME directory"));
    assert.ok(launchSpec.script.includes("Refusing unsafe WORKDIR"));
    assert.ok(launchSpec.script.includes("${WORKDIR:?}/neronet"));

    const probeScript = buildWslDependencyProbeScript();
    assert.ok(probeScript.includes("\n"));
    assert.ok(probeScript.includes('[ -n "${HOME:-}" ]'));

    const qrScript = buildWslXvfbQrCaptureScript(":99");
    assert.ok(qrScript.startsWith("export DISPLAY=:99\n"));
    assert.ok(qrScript.includes("${WORKDIR}/runtime/effective-display"));
    assert.ok(qrScript.includes("if command -v import"));

    // 5. Neutral WSL cwd must never point inside resources/prismux-daemon (prevents wslhost.exe NSIS lock)
    const neutralCwd = resolveNeutralWslCwd();
    assert.ok(neutralCwd.length > 0);
    assert.ok(existsSync(neutralCwd));
    assert.ok(!neutralCwd.toLowerCase().includes("prismux-daemon"));
  });

  test("executes WSL bash syntax checks and HOME/WORKDIR refusal guards when WSL is available", async (t) => {
    if (process.platform !== "win32") {
      t.skip("WSL2 execution test only runs on Windows hosts.");
      return;
    }
    const wslInfo = await listWslDistros();
    const running = wslInfo.distros.find(
      (d) => d.version >= 2 && d.state.toLowerCase() === "running",
    );
    if (!running) {
      t.skip("No running WSL2 distro available on this host.");
      return;
    }

    // 1. Verify bash -n syntax of all generated WSL scripts
    const scriptsToValidate = [
      buildWslProvisionScript({
        wslNeroNetTarballPath: "/mnt/c/Users/O'Brien/My Folder/neronet.tar.gz",
        linuxQqDebUrl: "https://dldir1.qq.com/qqfile/qq/QQNT/Linux/QQ.deb",
        installXvfb: true,
        installLinuxQq: true,
        installNeroNet: true,
      }),
      buildWslLaunchSpec({ distro: running.name, display: ":99" }).script,
      buildWslDependencyProbeScript(),
      buildWslXvfbQrCaptureScript(":99"),
      buildWslXvfbBlankScreenDiagScript(),
      buildWslXvfbInteractScript({ display: ":99", action: "click", x: 640, y: 400 }),
    ];
    for (const generated of scriptsToValidate) {
      const checkScript = `bash -n <<'__PRISMUX_EOF__'\n${generated}\n__PRISMUX_EOF__`;
      await execWslBashScript({
        distro: running.name,
        login: false,
        script: checkScript,
        timeoutMs: 10_000,
        allowInTest: true,
      });
    }

    // 2. Verify $WORKDIR expands to real user directory (never empty or literal-quoted) via stdin execution
    const echoScript = [
      ...buildWslWorkdirGuardLines(),
      'SUB=$(printf "%s" "${WORKDIR:?}/neronet.staging")',
      'printf "WORKDIR=%s|SUB=%s\\n" "${WORKDIR:?}" "$SUB"',
    ].join("\n");
    const { stdout } = await execWslBashScript({
      distro: running.name,
      script: echoScript,
      timeoutMs: 10_000,
      allowInTest: true,
    });
    const outLine = stdout.trim().split(/\r?\n/).pop() ?? "";
    assert.match(
      outLine,
      /^WORKDIR=\/.+\/\.prismux-qq-wsl\|SUB=\/.+\/\.prismux-qq-wsl\/neronet\.staging$/,
    );
    assert.ok(!outLine.includes('"'), "must never contain stray literal double quotes");

    // 3. Verify unsafe HOME="" and HOME="/" are strictly refused with exit code 31 before any mkdir/rm
    for (const unsafeHome of ["", "/"]) {
      const guardProbe = [
        `export HOME=${shellQuotePosix(unsafeHome)}`,
        ...buildWslWorkdirGuardLines(),
        "echo SHOULD_NOT_REACH",
      ].join("\n");
      await assert.rejects(
        () =>
          execWslBashScript({
            distro: running.name,
            login: false,
            script: guardProbe,
            timeoutMs: 10_000,
            allowInTest: true,
          }),
        (err: unknown) => {
          const e = err as { code?: unknown; stderr?: string; message?: string };
          assert.equal(e.code, 31);
          assert.match(e.stderr ?? e.message ?? "", /Refusing unsafe HOME directory/);
          return true;
        },
      );
    }
  });

  test("deletion guards refuse out-of-bounds paths and preserve non-installer user files", () => {
    const outerDir = mkdtempSync(join(tmpdir(), "pmx-qq-del-guard-"));
    tempDirs.push(outerDir);
    const runtimeDataDir = join(outerDir, "runtime-data");
    const outsideVictim = join(outerDir, "NeroNet-2.1.1-win-x64.zip");
    writeFileSync(outsideVictim, "precious-outside-data", "utf8");

    const manager = new NeroNetRuntimeManager(runtimeDataDir, new QqLogRingBuffer(50));
    const neronetDownloads = join(manager.getRuntimeRoot(), "downloads");
    mkdirSync(neronetDownloads, { recursive: true });
    const unrelatedInside = join(neronetDownloads, "user-notes.txt");
    const realArchive = join(neronetDownloads, "NeroNet-2.1.1-win-x64.zip");
    writeFileSync(unrelatedInside, "keep-me", "utf8");
    writeFileSync(realArchive, "archive-data", "utf8");

    // 1. Out-of-bounds path must NEVER be deleted
    manager.cleanupConsumedArchive(outsideVictim);
    assert.equal(existsSync(outsideVictim), true);

    // 2. Non-NeroNet filename inside downloads must NEVER be deleted
    manager.cleanupConsumedArchive(unrelatedInside);
    assert.equal(existsSync(unrelatedInside), true);

    // 3. Valid NeroNet archive inside downloads IS deleted, while non-empty downloads dir is kept
    manager.cleanupConsumedArchive(realArchive);
    assert.equal(existsSync(realArchive), false);
    assert.equal(existsSync(unrelatedInside), true);

    // 4. Stale runtime pruner deletes only old semver/staging dirs and keeps arbitrary user folders
    const oldVerDir = join(manager.getRuntimeRoot(), "win-x64-1.0.0");
    const stagingDir = join(manager.getRuntimeRoot(), "win-x64-2.1.1.staging-12345");
    const userFolder = join(manager.getRuntimeRoot(), "my-custom-backup");
    mkdirSync(oldVerDir, { recursive: true });
    mkdirSync(stagingDir, { recursive: true });
    mkdirSync(userFolder, { recursive: true });
    manager.pruneStaleRuntimeArtifacts("win-x64");
    assert.equal(existsSync(oldVerDir), false);
    assert.equal(existsSync(stagingDir), false);
    assert.equal(existsSync(userFolder), true);

    // 5. Windows installer pruner deletes only QQNT-Setup-*.exe(.part)? and preserves user files
    const installersDir = join(runtimeDataDir, "tmp", "installers");
    mkdirSync(installersDir, { recursive: true });
    const staleInstaller = join(installersDir, "QQNT-Setup-9.9.17-x64.exe");
    const stalePart = join(installersDir, "QQNT-Setup-9.9.17-x64.exe.part");
    const userFile = join(installersDir, "readme-keep.txt");
    writeFileSync(staleInstaller, "exe", "utf8");
    writeFileSync(stalePart, "part", "utf8");
    writeFileSync(userFile, "keep", "utf8");
    pruneStaleWindowsInstallers(runtimeDataDir);
    assert.equal(existsSync(staleInstaller), false);
    assert.equal(existsSync(stalePart), false);
    assert.equal(existsSync(userFile), true);
  });

  test("dynamic User-Agent matches bundled manifest version and settings persist atomically with corrupt backup", () => {
    assert.equal(PLUGIN_QQ_VERSION, manifest.version);
    assert.equal(PLUGIN_QQ_USER_AGENT, `Prismux-Plugin-QQ/${manifest.version}`);

    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-atomic-"));
    tempDirs.push(dir);
    const runtimeDir = join(dir, "runtime-data");
    mkdirSync(runtimeDir, { recursive: true });
    const settingsPath = join(runtimeDir, "mode-settings.json");
    writeFileSync(settingsPath, "{truncated-corrupt-json", "utf8");

    const controller = new QqRuntimeController({ pluginDataDir: dir });
    try {
      // Malformed JSON must leave a `.corrupt.*` backup instead of silently erasing user evidence
      const backups = readdirSync(runtimeDir).filter((f) =>
        f.startsWith("mode-settings.json.corrupt."),
      );
      assert.ok(backups.length >= 1, "corrupt mode-settings.json should be backed up");
      assert.equal(readFileSync(join(runtimeDir, backups[0]!), "utf8"), "{truncated-corrupt-json");

      // Saving valid settings uses atomic temp+rename leaving zero leftover `.tmp-*` files
      controller.updateSettings({ activeMode: "win-isolated", winIsolatedWsPort: 3099 });
      const tmpLeftovers = readdirSync(runtimeDir).filter((f) => f.startsWith(".tmp-"));
      assert.equal(tmpLeftovers.length, 0);
      const saved = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
      assert.equal(saved["activeMode"], "win-isolated");
      assert.equal(saved["winIsolatedWsPort"], 3099);

      // Re-loading ignores invalid field types and preserves valid fields
      writeFileSync(
        settingsPath,
        JSON.stringify({
          activeMode: "wsl-linux",
          winLocalWsPort: "invalid-port",
          wslWsPort: 3121,
          unknownInjectedField: "should-be-dropped",
        }),
        "utf8",
      );
      const controller2 = new QqRuntimeController({ pluginDataDir: dir });
      try {
        const snap = controller2.getSnapshot();
        assert.equal(snap.settings.activeMode, "wsl-linux");
        assert.equal(snap.settings.winLocalWsPort, 3001);
        assert.equal(snap.settings.wslWsPort, 3121);
        assert.equal(
          (snap.settings as unknown as Record<string, unknown>)["unknownInjectedField"],
          undefined,
        );
      } finally {
        controller2.dispose();
      }
    } finally {
      controller.dispose();
    }
  });

  test("prevents real-world tri-mode blockers: bundled win node, port 5100 alignment, isolated profile, and graceful stop", () => {
    // 1. Windows NeroNet asset bundles Node 24 so desktop users without system Node 24 work out of the box
    assert.match(NERONET_RELEASE_ASSETS["win-x64"].fileName, /win-x64-with-node\.zip$/);
    assert.equal(DEFAULT_QQ_MODE_SETTINGS.winLocalStatusPort, 5100);
    assert.equal(DEFAULT_QQ_MODE_SETTINGS.winIsolatedStatusPort, 5100);
    assert.equal(DEFAULT_QQ_MODE_SETTINGS.wslStatusPort, 5100);

    // 2. Never pass Prismux.exe / electron.exe as -NodePath; prefer bundled node.exe when present
    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-node-"));
    tempDirs.push(dir);
    assert.equal(
      resolveWinNodePathForNeroNet(
        dir,
        "C:\\Users\\Fish\\AppData\\Local\\Programs\\Prismux\\Prismux.exe",
      ),
      undefined,
    );
    assert.equal(
      resolveWinNodePathForNeroNet(dir, "C:\\Program Files\\nodejs\\node.exe"),
      "C:\\Program Files\\nodejs\\node.exe",
    );
    writeFileSync(join(dir, "node.exe"), "stub", "utf8");
    assert.equal(
      resolveWinNodePathForNeroNet(dir, "C:\\Program Files\\nodejs\\node.exe"),
      undefined,
    );

    // 3. Mode 2 generates isolated deployment.json and passes -DeploymentProfile / -HomeDirectory
    const profile = buildWinIsolatedDeploymentProfile({
      qqExecutable: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      neronetWinDir:
        "C:\\Users\\Test\\.prismux\\plugins\\qq\\runtime-data\\runtimes\\neronet\\win-x64-2.1.1",
      neronetHomeDir:
        "C:\\Users\\Test\\.prismux\\plugins\\qq\\runtime-data\\instances\\win-isolated\\neronet-data",
    });
    assert.equal(profile["schema"], 1);
    assert.equal(profile["mode"], "portable");
    assert.equal(profile["qqExecutable"], "C:\\Program Files\\Tencent\\QQNT\\QQ.exe");

    const mode2Launch = buildWinLocalLaunchSpec({
      neronetWinDir: dir,
      deploymentProfile: join(dir, "deployment.json"),
      homeDirectory: join(dir, "neronet-data"),
      botPid: 9001,
    });
    assert.ok(mode2Launch.args.includes("-DeploymentProfile"));
    assert.ok(mode2Launch.args.includes("-HomeDirectory"));

    // 4. Graceful stop helpers for Windows and WSL
    const stopWinArgs = buildWinStopNeroNetArgs({
      neronetWinDir: dir,
      homeDirectory: join(dir, "neronet-data"),
    });
    assert.ok(stopWinArgs.some((a) => a.endsWith("Stop-NeroNet.ps1")));
    assert.ok(stopWinArgs.includes("-HomeDirectory"));

    const stopWsl = buildWslStopNeroNetScript();
    assert.match(stopWsl, /Refusing unsafe HOME directory/);
    assert.match(stopWsl, /bash \.\/stop\.sh/);

    // 5. WSL launch waits for X11 socket and passes --wait 5; provisioner runs apt-get update before -f
    const wslSpec = buildWslLaunchSpec({ distro: "Ubuntu-24.04", display: ":99" });
    assert.match(wslSpec.script, /\/tmp\/\.X11-unix\/X99/);
    assert.match(wslSpec.script, /exec bash \.\/start\.sh --wait 5/);

    const provScript = buildWslProvisionScript({
      wslNeroNetTarballPath: null,
      linuxQqDebUrl: "https://example.com/linuxqq.deb",
      installXvfb: false,
      installLinuxQq: true,
      installNeroNet: false,
    });
    assert.match(
      provScript,
      /apt-get update -y && DEBIAN_FRONTEND=noninteractive apt-get install -f -y/,
    );
    assert.match(provScript, /--retry 2/);
  });

  test("fixes depth-3 NeroNet extraction, supports pre-downloaded WSL .deb, deduplicates empty WSL errors, and accelerates Range downloads", async () => {
    // 1. NeroNet extraction searches depth 4 (matching NeroNet-2.1.1-linux-x64-with-node/app/index.mjs at depth 3) and verifies exit 35
    const localDebScript = buildWslProvisionScript({
      wslNeroNetTarballPath: "/mnt/c/Users/Test/NeroNet-2.1.1-linux-x64-with-node.tar.gz",
      linuxQqDebUrl: "https://dldir1.qq.com/qqfile/qq/QQNT/Linux/QQ.deb",
      wslLinuxQqDebPath: "/mnt/c/Users/Test/linuxqq-x64.deb",
      installXvfb: true,
      installLinuxQq: true,
      installNeroNet: true,
    });
    assert.match(localDebScript, /-maxdepth 4 -name 'index\.mjs'/);
    assert.match(localDebScript, /exit 35/);
    assert.match(localDebScript, /DEB_TARGET='\/mnt\/c\/Users\/Test\/linuxqq-x64\.deb'/);
    assert.ok(
      !localDebScript.includes("curl -fL"),
      "local pre-downloaded .deb should bypass slow WSL curl",
    );

    // 2. extractExecErrorDetail handles empty stderr without blank/duplicated prefix
    const emptyStderrErr = Object.assign(new Error("WSL bash script timed out after 480000ms"), {
      stderr: "",
      stdout: "",
    });
    assert.equal(
      extractExecErrorDetail(emptyStderrErr),
      "WSL bash script timed out after 480000ms",
    );
    assert.equal(
      extractExecErrorDetail(new Error("WSL 依赖部署失败：WSL 依赖部署失败：dpkg lock busy")),
      "dpkg lock busy",
    );

    // 3. GitHub candidate builder adds mirrors only for https://github.com and preserves local test URLs
    const ghCandidates = buildGitHubDownloadCandidates(
      "https://github.com/RinkaSK/NeroNet/releases/download/v2.1.1/NeroNet-2.1.1-linux-x64-with-node.tar.gz",
    );
    assert.ok(ghCandidates.length >= 2);
    assert.equal(
      ghCandidates[ghCandidates.length - 1],
      "https://github.com/RinkaSK/NeroNet/releases/download/v2.1.1/NeroNet-2.1.1-linux-x64-with-node.tar.gz",
    );
    assert.deepEqual(buildGitHubDownloadCandidates("http://127.0.0.1:9999/test.bin"), [
      "http://127.0.0.1:9999/test.bin",
    ]);

    // 4. Multi-segment parallel HTTP Range downloader produces exact SHA-256 identical payload
    const payload = Buffer.alloc(128 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = (i * 31 + 17) & 0xff;
    }
    const expectedHash = createHash("sha256").update(payload).digest("hex");
    let rangeRequestCount = 0;

    const server = http.createServer((req, res) => {
      if (req.method === "HEAD") {
        res.writeHead(200, {
          "content-length": String(payload.length),
          "accept-ranges": "bytes",
        });
        res.end();
        return;
      }
      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
        rangeRequestCount += 1;
        const [startRaw, endRaw] = rangeHeader.slice(6).split("-");
        const start = Number.parseInt(startRaw || "0", 10);
        const end = endRaw ? Number.parseInt(endRaw, 10) : payload.length - 1;
        const slice = payload.subarray(start, end + 1);
        res.writeHead(206, {
          "content-length": String(slice.length),
          "content-range": `bytes ${start}-${end}/${payload.length}`,
          "accept-ranges": "bytes",
        });
        res.end(slice);
        return;
      }
      res.writeHead(200, { "content-length": String(payload.length) });
      res.end(payload);
    });

    await new Promise<void>((resolveListen) =>
      server.listen(0, "127.0.0.1", () => resolveListen()),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-range-"));
    tempDirs.push(dir);
    const outPath = join(dir, "payload.bin");
    try {
      await downloadFileAccelerated(`http://127.0.0.1:${port}/payload.bin`, outPath, {
        concurrency: 4,
        minBytesForParallel: 16 * 1024,
      });
      assert.ok(
        rangeRequestCount >= 4,
        `expected 4 parallel range requests, got ${rangeRequestCount}`,
      );
      const actualHash = createHash("sha256").update(readFileSync(outPath)).digest("hex");
      assert.equal(actualHash, expectedHash);
    } finally {
      server.close();
    }
  });

  test("parses Tencent IIFE/JSON rainbow configs, recognizes signed .deb/.exe URLs, auto-switches unreachable WSL apt mirrors, swarms multi-source downloads, reuses SHA-256 cache, and prevents concurrent provisionWsl runs", async () => {
    // 1. Real Tencent IIFE wrapper `;(function(){var params= {...}; ...})()` must parse cleanly
    const iifeSample = `
      ;(function(){var params= {"version":"3.2.35","x64DownloadUrl":{"deb":"https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.37/release/816b3c79/QQ_3.2.35_261103_amd64_01.deb"}};
      typeof callback_1888_config1 === "function" && callback_1888_config1(params)
      this.define && define(function (require, exports, module) {
      return params});
      })()
    `;
    const parsedIife = parseRainbowConfigJson(iifeSample);
    assert.equal(parsedIife?.["version"], "3.2.35");
    assert.equal(
      (parsedIife?.["x64DownloadUrl"] as Record<string, unknown>)?.["deb"],
      "https://qqdl.gtimg.cn/qqfile/QQNTV2/9.9.37/release/816b3c79/QQ_3.2.35_261103_amd64_01.deb",
    );

    const pureJson = parseRainbowConfigJson(
      '{"Windows":{"version":"9.9.37"},"Linux":{"version":"3.2.35"}}',
    );
    assert.equal((pureJson?.["Linux"] as Record<string, unknown>)?.["version"], "3.2.35");

    // 2. Signed URLs with query parameters are still recognized by extension
    assert.equal(
      urlHasFileExtension(
        "https://qqdl.gtimg.cn/qqfile/QQ_3.2.35_amd64_01.deb?sign=abc123&t=999",
        ".deb",
      ),
      true,
    );
    assert.equal(
      urlHasFileExtension(
        "https://qqdl.gtimg.cn/qqfile/QQ_9.9.37_x64_01.exe?sign=xyz&t=999",
        ".exe",
      ),
      true,
    );
    assert.equal(urlHasFileExtension("https://im.qq.com/linuxqq/index.shtml", ".deb"), false);

    // 3. WSL provision script includes temporary IPv4 APT_CONFIG mirror fallback, lock wait, scrot priority, and signed remote deb support
    const mirrorScript = buildWslProvisionScript({
      wslNeroNetTarballPath: null,
      linuxQqDebUrl: "https://qqdl.gtimg.cn/qqfile/QQ_3.2.35_amd64_01.deb?sign=abc&t=123",
      installXvfb: true,
      installLinuxQq: true,
      installNeroNet: false,
    });
    assert.match(mirrorScript, /Acquire::ForceIPv4 "true"/);
    assert.match(mirrorScript, /DPkg::Lock::Timeout "60"/);
    assert.match(mirrorScript, /mirrors\.aliyun\.com\/ubuntu/);
    assert.match(mirrorScript, /mirrors\.tuna\.tsinghua\.edu\.cn\/ubuntu/);
    assert.match(mirrorScript, /export APT_CONFIG="\$PMX_APT_CONF"/);
    assert.match(mirrorScript, /xvfb scrot curl ca-certificates/);
    assert.match(mirrorScript, /QQ_3\.2\.35_amd64_01\.deb\?sign=abc&t=123/);

    // 4. Multi-source swarm skips HTML/429 mirrors, accepts 206 even when Accept-Ranges header is omitted, and produces exact SHA-256
    const payload = Buffer.alloc(384 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = ((i * 53 + 7) ^ (i >> 8)) & 0xff;
    }
    const expectedHash = createHash("sha256").update(payload).digest("hex");
    let sourceAHits = 0;
    let sourceBHits = 0;
    let archiveDownloadHits = 0;

    const server = http.createServer((req, res) => {
      if (req.url === "/bad-html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<html><body>parking page</body></html>");
        return;
      }
      if (req.url === "/rate-limited") {
        res.writeHead(429, { "content-type": "text/plain" });
        res.end("Too Many Requests");
        return;
      }
      if (req.url === "/SHA256SUMS.txt") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(`${expectedHash}  NeroNet-2.1.1-linux-x64.tar.gz\n`);
        return;
      }
      if (
        req.url === "/source-a" ||
        req.url === "/source-b" ||
        req.url === "/NeroNet-2.1.1-linux-x64.tar.gz"
      ) {
        const rangeHeader = req.headers.range;
        if (typeof rangeHeader === "string" && rangeHeader.startsWith("bytes=")) {
          const [startRaw, endRaw] = rangeHeader.slice(6).split("-");
          const start = Number.parseInt(startRaw || "0", 10);
          const end = endRaw ? Number.parseInt(endRaw, 10) : payload.length - 1;
          const slice = payload.subarray(start, end + 1);
          if (req.url === "/source-a") sourceAHits += 1;
          if (req.url === "/source-b") sourceBHits += 1;
          if (req.url === "/NeroNet-2.1.1-linux-x64.tar.gz" && end > 0) archiveDownloadHits += 1;
          // Source A intentionally omits Accept-Ranges header (like ghfast.top) to verify GET-Range probing!
          res.writeHead(206, {
            "content-length": String(slice.length),
            "content-range": `bytes ${start}-${end}/${payload.length}`,
            ...(req.url === "/source-b" ? { "accept-ranges": "bytes" } : {}),
          });
          res.end(slice);
          return;
        }
        if (req.url === "/NeroNet-2.1.1-linux-x64.tar.gz") archiveDownloadHits += 1;
        res.writeHead(200, { "content-length": String(payload.length) });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolveListen) =>
      server.listen(0, "127.0.0.1", () => resolveListen()),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-swarm-"));
    tempDirs.push(dir);

    try {
      const outPath = join(dir, "swarm.bin");
      const swarmRes = await downloadFileSwarm(
        [`${base}/bad-html`, `${base}/rate-limited`, `${base}/source-a`, `${base}/source-b`],
        outPath,
        {
          officialUrl: `${base}/source-b`,
          chunkBytes: 64 * 1024,
          minBytesForSwarm: 32 * 1024,
          directSlots: 2,
          mirrorSlots: 2,
        },
      );
      assert.equal(swarmRes.usedSwarm, true);
      assert.equal(swarmRes.activeSources.length, 2);
      assert.ok(
        sourceAHits >= 2 && sourceBHits >= 2,
        "both healthy sources should serve range chunks",
      );
      assert.equal(createHash("sha256").update(readFileSync(outPath)).digest("hex"), expectedHash);

      // 5. Verified local cache hit skips duplicate download completely on retry
      const manager = new NeroNetRuntimeManager(dir, new QqLogRingBuffer(50));
      const assetOverride = {
        downloadUrl: `${base}/NeroNet-2.1.1-linux-x64.tar.gz`,
        checksumsUrl: `${base}/SHA256SUMS.txt`,
      };
      const first = await manager.installPlatformRuntime("linux-x64", {
        skipExtract: true,
        assetOverride,
      });
      assert.equal(first.sha256, expectedHash);
      const hitsAfterFirst = archiveDownloadHits;
      assert.ok(hitsAfterFirst >= 1);

      const second = await manager.installPlatformRuntime("linux-x64", {
        skipExtract: true,
        assetOverride,
      });
      assert.equal(second.sha256, expectedHash);
      assert.equal(
        archiveDownloadHits,
        hitsAfterFirst,
        "cached archive with matching SHA-256 must not re-download",
      );
    } finally {
      server.close();
    }

    // 6. Single-flight WSL provisioning lock deduplicates concurrent calls & background trigger
    const ctrlDir = mkdtempSync(join(tmpdir(), "pmx-qq-lock-"));
    tempDirs.push(ctrlDir);
    const controller = new QqRuntimeController({ pluginDataDir: ctrlDir });
    try {
      controller.acceptLicense(true);
      let detectCalls = 0;
      let releaseDetect!: () => void;
      const detectGate = new Promise<void>((resolveGate) => {
        releaseDetect = resolveGate;
      });
      controller.detectEnvironment = async () => {
        detectCalls += 1;
        await detectGate;
        return {
          platform: "win32",
          checkedAt: Date.now(),
          nodeVersion: process.version,
          windowsQqExecutable: null,
          runningQqProcesses: [],
          neronetWinInstalled: false,
          neronetWinDir: "",
          wslAvailable: false,
          wslDistros: [],
          selectedWslReport: null,
          modes: {
            "win-local": {
              mode: "win-local",
              available: true,
              readiness: "needs_setup",
              summary: "",
              blockers: [],
            },
            "win-isolated": {
              mode: "win-isolated",
              available: true,
              readiness: "needs_setup",
              summary: "",
              blockers: [],
            },
            "wsl-linux": {
              mode: "wsl-linux",
              available: false,
              readiness: "unavailable",
              summary: "",
              blockers: [],
            },
            "linux-native": {
              mode: "linux-native",
              available: false,
              readiness: "unavailable",
              summary: "",
              blockers: [],
            },
            "external-onebot": {
              mode: "external-onebot",
              available: true,
              readiness: "ready",
              summary: "",
              blockers: [],
            },
          },
        };
      };

      const bg1 = controller.startProvisionWslBackground();
      assert.equal(bg1.accepted, true);
      assert.equal(bg1.alreadyRunning, false);
      assert.equal(controller.isWslProvisioning(), true);
      assert.equal(controller.getSnapshot().phase, "installing");

      const bg2 = controller.startProvisionWslBackground();
      assert.equal(bg2.accepted, true);
      assert.equal(bg2.alreadyRunning, true);

      const joined = controller.provisionWsl();
      releaseDetect();
      await assert.rejects(() => joined, /未检测到可用的 WSL2 发行版/);
      assert.equal(
        detectCalls,
        1,
        "concurrent provisionWsl calls must share one single-flight execution",
      );
      assert.equal(controller.isWslProvisioning(), false);
    } finally {
      await controller.dispose();
    }
  });

  test("detects missing Linux QQ shared libs, installs libasound/xdotool/CJK font, isolates X11 env, trims Xvfb black borders, and validates xdotool click interaction", async () => {
    // 1. Dependency probe checks ldd missing shared libs
    const probeScript = buildWslDependencyProbeScript();
    assert.match(probeScript, /MISSING_QQ_LIBS=/);
    assert.match(probeScript, /ldd "\$QQ_BIN"/);

    // 2. Provision script repairs libasound2t64/libasound2, xdotool, and lightweight CJK font even if QQ .deb is already installed
    const repairScript = buildWslProvisionScript({
      wslNeroNetTarballPath: null,
      linuxQqDebUrl: null,
      installXvfb: false,
      installLinuxQq: false,
      repairLinuxQqLibs: true,
      installNeroNet: false,
    });
    assert.match(repairScript, /libasound2t64/);
    assert.match(repairScript, /libasound2/);
    assert.match(repairScript, /xdotool/);
    assert.match(repairScript, /fonts-wqy-microhei/);

    // 3. Launch script isolates Xvfb X11 from WSLg Wayland, waits on .X99-lock, and guards missing ldd libs
    const launchSpec = buildWslLaunchSpec({ distro: "Ubuntu-24.04", display: ":99" });
    assert.match(launchSpec.script, /unset WAYLAND_DISPLAY/);
    assert.match(launchSpec.script, /export XDG_SESSION_TYPE=x11/);
    assert.match(launchSpec.script, /export GDK_BACKEND=x11/);
    assert.match(launchSpec.script, /export ELECTRON_OZONE_PLATFORM_HINT=x11/);
    assert.match(launchSpec.script, /\/tmp\/\.X99-lock/);
    assert.match(launchSpec.script, /LINUX_QQ_MISSING_LIBS:/);

    // 4. Blank-screen detection & active-window auto-trim on synthetic 8-bit RGB PNGs
    const { deflateSync } = await import("node:zlib");
    const makeRgbPng = (
      w: number,
      h: number,
      paint?: (x: number, y: number) => [number, number, number],
    ): Buffer => {
      const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[i] = c >>> 0;
      }
      const chunk = (type: string, data: Buffer): Buffer => {
        const t = Buffer.from(type, "ascii");
        const len = Buffer.allocUnsafe(4);
        len.writeUInt32BE(data.length, 0);
        const body = Buffer.concat([t, data]);
        let crc = 0xffffffff;
        for (let i = 0; i < body.length; i += 1)
          crc = crcTable[(crc ^ body[i]!) & 0xff]! ^ (crc >>> 8);
        const cBuf = Buffer.allocUnsafe(4);
        cBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
        return Buffer.concat([len, body, cBuf]);
      };
      const ihdr = Buffer.allocUnsafe(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;
      ihdr[9] = 2;
      ihdr[10] = 0;
      ihdr[11] = 0;
      ihdr[12] = 0;
      const raw = Buffer.alloc(h * (1 + w * 3));
      if (paint) {
        for (let y = 0; y < h; y += 1) {
          const row = y * (1 + w * 3) + 1;
          for (let x = 0; x < w; x += 1) {
            const [r, g, b] = paint(x, y);
            raw[row + x * 3] = r;
            raw[row + x * 3 + 1] = g;
            raw[row + x * 3 + 2] = b;
          }
        }
      }
      return Buffer.concat([
        sig,
        chunk("IHDR", ihdr),
        chunk("IDAT", deflateSync(raw)),
        chunk("IEND", Buffer.alloc(0)),
      ]);
    };

    const pureBlack = makeRgbPng(400, 300);
    const blankRes = analyzeAndTrimXvfbPng(pureBlack);
    assert.equal(blankRes.supported, true);
    assert.equal(blankRes.isBlank, true);
    assert.equal(blankRes.trimmed, false);

    // Centered 160x200 bright QQ card inside 800x600 black Xvfb root
    const withWindow = makeRgbPng(800, 600, (x, y) =>
      x >= 320 && x < 480 && y >= 200 && y < 400 ? [245, 245, 245] : [0, 0, 0],
    );
    const trimmedRes = analyzeAndTrimXvfbPng(withWindow, 20);
    assert.equal(trimmedRes.supported, true);
    assert.equal(trimmedRes.isBlank, false);
    assert.equal(trimmedRes.trimmed, true);
    assert.equal(trimmedRes.originalWidth, 800);
    assert.equal(trimmedRes.originalHeight, 600);
    assert.equal(trimmedRes.cropLeft, 300);
    assert.equal(trimmedRes.cropTop, 180);
    assert.equal(trimmedRes.width, 200);
    assert.equal(trimmedRes.height, 240);
    // Re-parsing the trimmed PNG verifies valid lossless PNG output
    const roundTrip = analyzeAndTrimXvfbPng(trimmedRes.pngBuffer, 0);
    assert.equal(roundTrip.supported, true);
    assert.equal(roundTrip.isBlank, false);
    assert.equal(roundTrip.originalWidth, 200);
    assert.equal(roundTrip.originalHeight, 240);

    // 5. xdotool interact script validates coordinates & key allowlist strictly
    const clickScript = buildWslXvfbInteractScript({
      display: ":99",
      action: "click",
      x: 512.4,
      y: 310.7,
    });
    assert.match(clickScript, /export DISPLAY=:99/);
    assert.match(clickScript, /unset WAYLAND_DISPLAY/);
    assert.match(clickScript, /xdotool mousemove --sync 512 311 click 1/);
    const keyScript = buildWslXvfbInteractScript({ display: ":99", action: "key", key: "Return" });
    assert.match(keyScript, /xdotool key --clearmodifiers Return/);
    assert.throws(() => buildWslXvfbInteractScript({ action: "click", x: -5, y: 100 }));
    assert.throws(() => buildWslXvfbInteractScript({ action: "key", key: "Return; rm -rf /" }));
  });

  test("WslWebUiProxy rewrites Host/Origin/Location headers and serves upstream NeroNet WebUI cleanly", async () => {
    let seenHost = "";
    let seenOrigin = "";
    const upstream = http.createServer((req, res) => {
      seenHost = String(req.headers.host ?? "");
      seenOrigin = String(req.headers.origin ?? "");
      if (req.url === "/redirect") {
        const port = (upstream.address() as { port: number }).port;
        res.writeHead(302, { Location: `http://127.0.0.1:${port}/dashboard` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, host: seenHost, origin: seenOrigin }));
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    const upstreamPort = (upstream.address() as { port: number }).port;
    const proxy = new WslWebUiProxy({ upstreamPort, preferredLocalPort: 0 });
    try {
      const localUrl = await proxy.start();
      assert.match(localUrl, /^http:\/\/127\.0\.0\.1:\d+$/);

      const res = await fetch(`${localUrl}/api/test`, {
        headers: { Origin: localUrl },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; host: string; origin: string };
      assert.equal(body.ok, true);
      assert.equal(body.host, `127.0.0.1:${upstreamPort}`);
      assert.equal(body.origin, `http://127.0.0.1:${upstreamPort}`);

      const redir = await fetch(`${localUrl}/redirect`, { redirect: "manual" });
      assert.equal(redir.status, 302);
      assert.equal(redir.headers.get("location"), `${localUrl}/dashboard`);
    } finally {
      await proxy.close();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  test("readNeroNetMetadataAndSecrets extracts botUin, localToken, webuiPort, initialPassword & passwordChanged", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "prismux-qq-meta-"));
    tempDirs.push(dataDir);
    const cfgDir = join(dataDir, "config");
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, "runtime.json"), JSON.stringify({ webuiPort: 5199 }), "utf8");
    writeFileSync(join(cfgDir, "local-token"), "tok-secret-123\n", "utf8");
    writeFileSync(
      join(cfgDir, "webui.json"),
      JSON.stringify({ mustChangePassword: false }),
      "utf8",
    );
    writeFileSync(
      join(dataDir, "account-binding.json"),
      JSON.stringify({ uin: "3922300018" }),
      "utf8",
    );
    writeFileSync(join(dataDir, "webui-initial-password.txt"), "InitPass_ABC123\n", "utf8");

    const first = await readNeroNetMetadataAndSecrets({
      mode: "win-local",
      winDataDir: dataDir,
    });
    assert.equal(first.webuiPort, 5199);
    assert.equal(first.botUin, "3922300018");
    assert.equal(first.localToken, "tok-secret-123");
    assert.equal(first.initialPassword, "InitPass_ABC123");
    assert.equal(first.passwordChanged, false);

    // After user changes password, NeroNet deletes webui-initial-password.txt while keeping webui.json
    rmSync(join(dataDir, "webui-initial-password.txt"), { force: true });
    const afterChange = await readNeroNetMetadataAndSecrets({
      mode: "win-local",
      winDataDir: dataDir,
    });
    assert.equal(afterChange.initialPassword, null);
    assert.equal(afterChange.passwordChanged, true);

    // WSL bridge scripts always guard WORKDIR and target 127.0.0.1 loopback
    assert.match(buildWslTcpBridgeBashScript(5099), /port: 5099/);
    assert.match(buildWslTcpBridgeBashScript(5099), /host: "127\.0\.0\.1"/);
    assert.match(buildWslNeroNetStatusProbeScript(5100), /port: 5100/);
    assert.match(buildWslNeroNetMetadataScript(), /webui-initial-password\.txt/);
  });

  test("OneBotWsBridge auto-reconnects after unexpected server disconnect and configure() preserves stored accessToken", async () => {
    let connectionCount = 0;
    const server = http.createServer((_req, res) => {
      res.statusCode = 426;
      res.end("Upgrade Required");
    });
    const serverSockets = new Set<import("node:net").Socket>();
    server.on("upgrade", (req, socket) => {
      const netSock = socket as import("node:net").Socket;
      serverSockets.add(netSock);
      netSock.once("close", () => serverSockets.delete(netSock));
      netSock.once("end", () => netSock.destroy());
      netSock.once("error", () => netSock.destroy());
      connectionCount += 1;
      const key = String(req.headers["sec-websocket-key"] ?? "");
      const accept = createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      netSock.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );
      if (connectionCount === 1) {
        // Drop first connection to simulate WSL/NeroNet transient disconnect.
        setTimeout(() => netSock.destroy(), 30);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const wsPort = (server.address() as { port: number }).port;

    let openCount = 0;
    let closeCount = 0;
    const bridge = new OneBotWsBridge(
      {
        mode: "forward-ws",
        wsUrl: `ws://127.0.0.1:${wsPort}`,
        ownerQqId: "10001",
        authorizedGroups: [],
        reconnectIntervalMs: 120,
        heartbeatIntervalMs: 5000,
      },
      {
        autoReconnect: true,
        onOpen: () => {
          openCount += 1;
        },
        onClose: () => {
          closeCount += 1;
        },
      },
    );
    try {
      await bridge.connect();
      const deadline = Date.now() + 4000;
      while (openCount < 2 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 40));
      }
      assert.ok(openCount >= 2, `Expected auto-reconnect openCount >= 2, got ${openCount}`);
      assert.ok(closeCount >= 1);
      assert.equal(bridge.isConnected(), true);
    } finally {
      await bridge.close();
      for (const s of serverSockets) s.destroy();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    // Verify QqPluginRuntime.configure() preserves accessToken when omitted in UI save payload
    const dataDir = mkdtempSync(join(tmpdir(), "prismux-qq-cfg-"));
    tempDirs.push(dataDir);
    const credMap = new Map<string, string>();
    const runtime = new QqPluginRuntime(
      {
        manifest,
        realm: "daemon",
        distribution: "managed",
        dataDir,
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        effect: () => {},
        credentials: {
          get: async (k) => credMap.get(k) ?? null,
          set: async (k, v) => {
            credMap.set(k, v);
          },
          delete: async (k) => {
            credMap.delete(k);
          },
        },
      },
      { pluginDataDir: dataDir, autoAdoptRunning: false },
    );
    try {
      const saved1 = await runtime.configure({
        mode: "forward-ws",
        wsUrl: "ws://127.0.0.1:3021",
        ownerQqId: "1661715118",
        authorizedGroups: [],
        accessToken: "super-secret-neronet-token",
      });
      assert.equal(saved1.hasAccessToken, true);

      const saved2 = await runtime.configure({
        mode: "forward-ws",
        wsUrl: "ws://127.0.0.1:3021",
        ownerQqId: "1661715118",
        authorizedGroups: ["987654321"],
      });
      assert.equal(saved2.hasAccessToken, true);
      assert.deepEqual(saved2.authorizedGroups, ["987654321"]);
    } finally {
      await runtime.dispose();
    }
  });

  test("preserves activeMode (wsl-linux), licenseAccepted, wslDistro, ownerQqId and authorizedGroups across plugin upgrades using persistent dataDir", async () => {
    const persistentDataDir = mkdtempSync(join(tmpdir(), "prismux-qq-upgrade-data-"));
    tempDirs.push(persistentDataDir);
    const credMap = new Map<string, string>();
    const makeCtx = (version: string) => ({
      manifest: { ...manifest, version },
      realm: "daemon" as const,
      distribution: "managed" as const,
      dataDir: persistentDataDir,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      effect: () => {},
      credentials: {
        get: async (k: string) => credMap.get(k) ?? null,
        set: async (k: string, v: string) => {
          credMap.set(k, v);
        },
        delete: async (k: string) => {
          credMap.delete(k);
        },
      },
    });

    // Simulate v0.2.9-rc.8 saving WSL mode, license acceptance, and OneBot routing
    const runtimeV1 = new QqPluginRuntime(makeCtx("0.2.9-rc.8"), {
      autoAdoptRunning: false,
    });
    try {
      const controllerV1 = runtimeV1.getController();
      controllerV1.updateSettings({
        activeMode: "wsl-linux",
        wslDistro: "Ubuntu-24.04",
        wslDisplay: ":99",
      });
      controllerV1.acceptLicense(true);
      await runtimeV1.configure({
        mode: "forward-ws",
        wsUrl: "ws://127.0.0.1:3021",
        ownerQqId: "3922300018",
        authorizedGroups: ["888888", "999999"],
        accessToken: "persisted-upgrade-token",
      });
    } finally {
      await runtimeV1.dispose();
    }

    // Simulate mounting upgraded v0.2.9-rc.9 against the same persistent plugin-data/qq dir
    const runtimeV2 = new QqPluginRuntime(makeCtx("0.2.9-rc.9"), {
      autoAdoptRunning: false,
    });
    try {
      await runtimeV2.hydrateStoredToken();
      const snapshotV2 = runtimeV2.getController().getSnapshot();
      assert.equal(snapshotV2.activeMode, "wsl-linux");
      assert.equal(snapshotV2.settings.activeMode, "wsl-linux");
      assert.equal(snapshotV2.settings.wslDistro, "Ubuntu-24.04");
      assert.equal(snapshotV2.settings.wslDisplay, ":99");
      assert.equal(snapshotV2.settings.licenseAccepted, true);

      const statusV2 = runtimeV2.getStatus();
      assert.equal(statusV2.config.ownerQqId, "3922300018");
      assert.equal(statusV2.config.wsUrl, "ws://127.0.0.1:3021");
      assert.deepEqual(statusV2.config.authorizedGroups, ["888888", "999999"]);
      assert.equal(statusV2.config.hasAccessToken, true);
    } finally {
      await runtimeV2.dispose();
    }
  });

  test("autoStartIfConfigured defaults to enabled, respects license/disabled/readiness gates, and launches when ready", async () => {
    const dir = createTempDir();
    let startedMode: string | null = null;
    const offlineProbe = async () => ({
      reachable: false,
      ready: false,
      waitingForLogin: false,
      state: "unreachable",
      reason: null,
      selfId: null,
      rawStatusCode: null,
    });

    const controller: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      wslStatusProber: offlineProbe,
      winStatusProber: offlineProbe,
      wslDependencyInspector: async (distro) => ({
        distro,
        hasNode24: true,
        nodeVersion: "v24.14.0",
        hasXvfb: true,
        hasLinuxQq: true,
        hasCaptureTool: true,
        hasNeroNet: true,
      }),
      startModeOverride: async (mode) => {
        startedMode = mode;
        return controller.getSnapshot();
      },
    });

    assert.equal(controller.getSettings().autoStartOnLaunch, true);
    assert.equal(controller.getSettings().autoStopOnHostExit, true);

    const noLicenseRes = await controller.autoStartIfConfigured();
    assert.equal(noLicenseRes.started, false);
    assert.equal(noLicenseRes.reason, "license-not-accepted");
    assert.equal(startedMode, null);

    controller.acceptLicense(true);
    controller.updateSettings({ activeMode: "wsl-linux", wslDistro: "Ubuntu-24.04" });

    controller.updateSettings({ autoStartOnLaunch: false });
    const disabledRes = await controller.autoStartIfConfigured();
    assert.equal(disabledRes.started, false);
    assert.equal(disabledRes.reason, "autostart-disabled");
    assert.equal(startedMode, null);

    controller.updateSettings({ autoStartOnLaunch: true });
    const startedRes = await controller.autoStartIfConfigured();
    assert.equal(startedRes.started, true);
    assert.equal(startedRes.adopted, false);
    assert.equal(startedRes.reason, "started");
    assert.equal(startedMode, "wsl-linux");
    assert.notEqual(controller.getSnapshot().phase, "error");

    await controller.dispose();

    const reloaded = new QqRuntimeController({
      pluginDataDir: dir,
      wslStatusProber: offlineProbe,
      winStatusProber: offlineProbe,
    });
    assert.equal(reloaded.getSettings().autoStartOnLaunch, true);
    assert.equal(reloaded.getSettings().autoStopOnHostExit, true);
    reloaded.updateSettings({ autoStartOnLaunch: false, autoStopOnHostExit: false });
    await reloaded.dispose();

    const reloadedFalse = new QqRuntimeController({
      pluginDataDir: dir,
      wslStatusProber: offlineProbe,
      winStatusProber: offlineProbe,
    });
    assert.equal(reloadedFalse.getSettings().autoStartOnLaunch, false);
    assert.equal(reloadedFalse.getSettings().autoStopOnHostExit, false);
    await reloadedFalse.dispose();
  });

  test("autoStartIfConfigured skips gracefully without entering error state when mode prerequisites are missing", async () => {
    const dir = createTempDir();
    let startCalls = 0;
    const offlineProbe = async () => ({
      reachable: false,
      ready: false,
      waitingForLogin: false,
      state: "unreachable",
      reason: null,
      selfId: null,
      rawStatusCode: null,
    });

    const controller: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      wslStatusProber: offlineProbe,
      winStatusProber: offlineProbe,
      winQqProcessLister: async () => [{ pid: 9999 }],
      startModeOverride: async () => {
        startCalls += 1;
        return controller.getSnapshot();
      },
    });
    controller.acceptLicense(true);
    controller.updateSettings({
      activeMode: "win-local",
      winLocalAdminPid: 9999,
      autoStartOnLaunch: true,
    });

    const res = await controller.autoStartIfConfigured();
    assert.equal(res.started, false);
    assert.equal(res.skipped, true);
    assert.equal(res.reason, "win-local-only-admin-qq");
    assert.equal(startCalls, 0);
    assert.equal(controller.getSnapshot().phase, "stopped");
    await controller.dispose();
  });

  test("autoStartIfConfigured auto-discovers default WSL2 distro when wslDistro is empty and retries transient cold-start failures", async () => {
    const dir = createTempDir();
    let inspectCalls = 0;
    let startedMode: string | null = null;
    const offlineProbe = async () => ({
      reachable: false,
      ready: false,
      waitingForLogin: false,
      state: "unreachable",
      reason: null,
      selfId: null,
      rawStatusCode: null,
    });

    const controller: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      wslStatusProber: offlineProbe,
      winStatusProber: offlineProbe,
      wslDistroLister: async () => ({
        available: true,
        distros: [{ name: "Ubuntu-24.04", version: 2, isDefault: true }],
      }),
      wslDependencyInspector: async (distro) => {
        inspectCalls += 1;
        // First call simulates cold WSL2 VM boot timeout (all-false + null nodeVersion).
        if (inspectCalls === 1) {
          return {
            distro,
            hasNode24: false,
            nodeVersion: null,
            hasXvfb: false,
            hasLinuxQq: false,
            hasCaptureTool: false,
            hasNeroNet: false,
          };
        }
        return {
          distro,
          hasNode24: true,
          nodeVersion: "v24.14.0",
          hasXvfb: true,
          hasLinuxQq: true,
          hasCaptureTool: true,
          hasNeroNet: true,
        };
      },
      autoStartRetryDelaysMs: [25],
      startModeOverride: async (mode) => {
        startedMode = mode;
        return controller.getSnapshot();
      },
    });

    controller.acceptLicense(true);
    controller.updateSettings({ activeMode: "wsl-linux", wslDistro: "", autoStartOnLaunch: true });

    const first = await controller.autoStartIfConfigured();
    assert.equal(first.started, false);
    assert.equal(first.reason, "wsl-cold-timeout");
    assert.equal(controller.getSettings().wslDistro, "Ubuntu-24.04");

    // Wait for bounded auto-retry timer to fire and launch successfully.
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(inspectCalls >= 2, true);
    assert.equal(startedMode, "wsl-linux");
    await controller.dispose();
  });

  test("dispose() honors autoStopOnHostExit switch for WSL/managed instances (true stops supervisor, false detaches cleanly)", async () => {
    const onlineProbe = async () => ({
      reachable: true,
      ready: true,
      waitingForLogin: false,
      state: "ready",
      reason: null,
      selfId: "123456789",
      rawStatusCode: 200,
    });

    const dirRelease = createTempDir();
    const stopCallsRelease: Array<{ mode: string; distro: string | null }> = [];
    const ctrlRelease = new QqRuntimeController({
      pluginDataDir: dirRelease,
      wslStatusProber: onlineProbe,
      stopSupervisorOverride: async (mode, _home, distro) => {
        stopCallsRelease.push({ mode, distro });
      },
    });
    ctrlRelease.acceptLicense(true);
    ctrlRelease.updateSettings({
      activeMode: "wsl-linux",
      wslDistro: "Ubuntu-24.04",
      autoStopOnHostExit: true,
    });
    const adopted1 = await ctrlRelease.adoptRunningInstanceIfAvailable();
    assert.equal(adopted1, true);
    await ctrlRelease.dispose();
    assert.equal(stopCallsRelease.length, 1);
    assert.deepEqual(stopCallsRelease[0], { mode: "wsl-linux", distro: "Ubuntu-24.04" });

    const dirKeepAlive = createTempDir();
    const stopCallsKeepAlive: Array<{ mode: string; distro: string | null }> = [];
    const ctrlKeepAlive = new QqRuntimeController({
      pluginDataDir: dirKeepAlive,
      wslStatusProber: onlineProbe,
      stopSupervisorOverride: async (mode, _home, distro) => {
        stopCallsKeepAlive.push({ mode, distro });
      },
    });
    ctrlKeepAlive.acceptLicense(true);
    ctrlKeepAlive.updateSettings({
      activeMode: "wsl-linux",
      wslDistro: "Ubuntu-24.04",
      autoStopOnHostExit: false,
    });
    const adopted2 = await ctrlKeepAlive.adoptRunningInstanceIfAvailable();
    assert.equal(adopted2, true);
    await ctrlKeepAlive.dispose();
    assert.equal(stopCallsKeepAlive.length, 0);
  });

  test("post-update OneBot reconnect: syncs real onebotWsPort & exact onebotAccessToken (incl. empty), falls back on 401, and avoids persisting ephemeral WSL tunnel URLs", async () => {
    // 1. Metadata extraction prefers onebot_<uin>.json real wsPort & exact accessToken (even "") over local-token
    const dataDir = createTempDir();
    const cfgDir = join(dataDir, "config");
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, "local-token"), "stale-local-token\n", "utf8");
    writeFileSync(
      join(dataDir, "account-binding.json"),
      JSON.stringify({ uin: "20260001" }),
      "utf8",
    );
    writeFileSync(
      join(cfgDir, "onebot_20260001.json"),
      JSON.stringify({
        network: {
          wsServers: [{ enable: true, host: "127.0.0.1", port: 3088, accessToken: "" }],
        },
      }),
      "utf8",
    );

    const meta = await readNeroNetMetadataAndSecrets({
      mode: "win-local",
      winDataDir: dataDir,
    });
    assert.equal(meta.botUin, "20260001");
    assert.equal(meta.onebotWsPort, 3088);
    assert.equal(meta.onebotAccessToken, "");
    assert.equal(meta.localToken, "stale-local-token");

    // Verify WSL metadata script extracts live runtimeWsPort (/proc NERONET_ONEBOT_WS_PORT + effective-ws-port) & static onebotWsPort / onebotAccessToken
    const wslScript = buildWslNeroNetMetadataScript();
    assert.match(wslScript, /NERONET_ONEBOT_WS_PORT/);
    assert.match(wslScript, /effective-ws-port/);
    assert.match(wslScript, /runtimeWsPort/);
    assert.match(wslScript, /onebotWsPort/);
    assert.match(wslScript, /onebotAccessToken/);
    const wslLaunch = buildWslLaunchSpec({ distro: "Ubuntu-24.04", wsPort: 3021 });
    assert.match(wslLaunch.script, /effective-ws-port/);

    // 2. Live runtimeWsPort (3021) MUST take precedence over static onebot_<uin>.json port (3001),
    //    and when a port fails with socket hang up it falls back cleanly to the next candidate port,
    //    while 401 falls back cleanly to the next candidate token.
    const ctrlDir = createTempDir();
    const attempts: Array<{
      wsUrl: string;
      selfId: string | null;
      token: string | null | undefined;
      force: boolean | undefined;
    }> = [];
    let connected = false;
    const ctrl: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: ctrlDir,
      isOneBotConnected: () => connected,
      winStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "20260001",
        rawStatusCode: 200,
      }),
      metadataReader: async () => ({
        botUin: "20260001",
        localToken: "fallback-local-tok",
        runtimeWsPort: 3021,
        onebotWsPort: 3001,
        onebotAccessToken: "primary-onebot-tok",
        webuiPort: 5100,
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
        effectiveDisplay: null,
      }),
      onReadyForOneBot: async (wsUrl, selfId, accessToken, opts) => {
        attempts.push({ wsUrl, selfId, token: accessToken, force: opts?.force });
        if (accessToken === "primary-onebot-tok") {
          throw new Error("OneBot forward-ws rejected upgrade with HTTP 401.");
        }
        connected = true;
      },
    });
    try {
      ctrl.acceptLicense(true);
      ctrl.updateSettings({ activeMode: "win-local", winLocalWsPort: 3011 });
      const adopted = await ctrl.adoptRunningInstanceIfAvailable();
      assert.equal(adopted, true);

      attempts.length = 0;
      connected = false;
      const res = await ctrl.triggerOneBotReconnect();
      assert.equal(res.ok, true);
      assert.equal(res.wsUrl, "ws://127.0.0.1:3021");
      assert.equal(connected, true);
      assert.equal(attempts.length, 2);
      assert.equal(attempts[0]?.wsUrl, "ws://127.0.0.1:3021");
      assert.equal(attempts[0]?.token, "primary-onebot-tok");
      assert.equal(attempts[0]?.force, true);
      assert.equal(attempts[1]?.wsUrl, "ws://127.0.0.1:3021");
      assert.equal(attempts[1]?.token, "fallback-local-tok");
      assert.equal(attempts[1]?.force, true);
    } finally {
      await ctrl.dispose();
    }

    // 3. When runtimeWsPort is unavailable, configured mode port is tried BEFORE static onebot_<uin>.json port,
    //    and a "socket hang up" error automatically falls back to the static port.
    const fallbackDir = createTempDir();
    const portAttempts: string[] = [];
    const ctrlFallback = new QqRuntimeController({
      pluginDataDir: fallbackDir,
      winStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "20260001",
        rawStatusCode: 200,
      }),
      metadataReader: async () => ({
        botUin: "20260001",
        localToken: "tok",
        runtimeWsPort: null,
        onebotWsPort: 3088,
        onebotAccessToken: "tok",
        webuiPort: 5100,
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
        effectiveDisplay: null,
      }),
      onReadyForOneBot: async (wsUrl) => {
        portAttempts.push(wsUrl);
        if (wsUrl.endsWith(":3001")) {
          throw new Error("socket hang up");
        }
      },
    });
    try {
      ctrlFallback.acceptLicense(true);
      ctrlFallback.updateSettings({ activeMode: "win-local", winLocalWsPort: 3001 });
      const res = await ctrlFallback.triggerOneBotReconnect();
      assert.equal(res.ok, true);
      assert.equal(res.wsUrl, "ws://127.0.0.1:3088");
      assert.deepEqual(portAttempts, ["ws://127.0.0.1:3001", "ws://127.0.0.1:3088"]);
    } finally {
      await ctrlFallback.dispose();
    }
  });

  test("OneBotWsBridge forward-ws handshake fails fast on hung socket without deadlocking", async () => {
    const hungSockets = new Set<net.Socket>();
    const hungServer = net.createServer((socket) => {
      hungSockets.add(socket);
      socket.on("close", () => hungSockets.delete(socket));
      // Intentionally accept TCP and never send HTTP 101 upgrade response
    });
    await new Promise<void>((resolveListen) =>
      hungServer.listen(0, "127.0.0.1", () => resolveListen()),
    );
    const hungPort = (hungServer.address() as net.AddressInfo).port;

    let bridge: OneBotWsBridge | null = null;
    const startedAt = Date.now();
    try {
      bridge = new OneBotWsBridge(
        {
          mode: "forward-ws",
          wsUrl: `ws://127.0.0.1:${hungPort}`,
          ownerQqId: "123456789",
          authorizedGroups: [],
        },
        { handshakeTimeoutMs: 500 },
      );
      await assert.rejects(() => bridge!.connect(), /handshake timed out/i);
      const elapsedMs = Date.now() - startedAt;
      assert.ok(elapsedMs < 2_500, `Expected fast handshake timeout (<2500ms), got ${elapsedMs}ms`);
    } finally {
      if (bridge) {
        await bridge.close();
      }
      for (const s of hungSockets) {
        s.destroy();
      }
      await new Promise<void>((resolveClose) => hungServer.close(() => resolveClose()));
    }
  });

  test("QqRuntimeController yields to active OneBotWsBridge reconnect backoff instead of thrashing duplicate handshakes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prismux-qq-reconn-grace-"));
    tempDirs.push(dir);
    let readyCalls = 0;
    let bridgeReconnecting = true;
    const ctrl: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      isOneBotConnected: () => false,
      isOneBotReconnecting: () => bridgeReconnecting,
      winStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "20260001",
        rawStatusCode: 200,
      }),
      metadataReader: async () => ({
        botUin: "20260001",
        localToken: "tok",
        runtimeWsPort: null,
        onebotWsPort: 3001,
        onebotAccessToken: "tok",
        webuiPort: 5100,
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
        effectiveDisplay: null,
      }),
      onReadyForOneBot: async () => {
        readyCalls += 1;
      },
    });
    try {
      ctrl.acceptLicense(true);
      ctrl.updateSettings({ activeMode: "win-local", winLocalWsPort: 3001 });
      const internalCtrl = ctrl as unknown as {
        phase: string;
        startStatusPolling: (mode: "win-local") => void;
        clearPollTimer: () => void;
      };
      internalCtrl.phase = "ready";
      // During grace window while bridge is actively reconnecting, polling must NOT spawn duplicate handshakes
      internalCtrl.startStatusPolling("win-local");
      await new Promise((resolve) => setTimeout(resolve, 60));
      internalCtrl.clearPollTimer();
      assert.equal(readyCalls, 0, "Poller must yield while OneBotWsBridge is already reconnecting");

      // Once bridge stops reconnecting and remains disconnected, poller immediately triggers reconnect
      bridgeReconnecting = false;
      internalCtrl.startStatusPolling("win-local");
      await new Promise((resolve) => setTimeout(resolve, 60));
      internalCtrl.clearPollTimer();
      assert.equal(readyCalls, 1, "Poller should reconnect once bridge is no longer reconnecting");
    } finally {
      await ctrl.dispose();
    }

    const idleBridge = new OneBotWsBridge({
      mode: "forward-ws",
      wsUrl: "ws://127.0.0.1:3001",
      ownerQqId: "123456789",
      authorizedGroups: [],
    });
    assert.equal(idleBridge.isReconnecting(), false);
    await idleBridge.close();
    assert.equal(idleBridge.isReconnecting(), false);
  });

  test("unowned wsl-linux dispose() NEVER stops external WSL NeroNet, and upgrade/reload preserves adopted instances", async () => {
    assert.equal(
      isLiveWslBlockedByTestGuard(),
      true,
      "node --test must block live wsl.exe execution by default",
    );
    await assert.rejects(
      () => execWslBashScript({ distro: "Ubuntu-24.04", script: "echo should-be-blocked" }),
      /LIVE_WSL_BLOCKED_IN_TEST/,
    );

    // 1. Unstarted / unadopted wsl-linux controller with autoStopOnHostExit: true MUST NOT probe or stop WSL on dispose()
    const unownedDir = createTempDir();
    let probeCalls = 0;
    let stopCalls = 0;
    const unownedCtrl = new QqRuntimeController({
      pluginDataDir: unownedDir,
      wslStatusProber: async () => {
        probeCalls += 1;
        return {
          reachable: true,
          ready: true,
          waitingForLogin: false,
          state: "ready",
          reason: null,
          selfId: "3922300018",
          rawStatusCode: 200,
        };
      },
      stopSupervisorOverride: async () => {
        stopCalls += 1;
      },
    });
    unownedCtrl.acceptLicense(true);
    unownedCtrl.updateSettings({
      activeMode: "wsl-linux",
      wslDistro: "Ubuntu-24.04",
      autoStopOnHostExit: true,
    });
    await unownedCtrl.dispose();
    assert.equal(probeCalls, 0, "unowned dispose() must never probe external WSL");
    assert.equal(stopCalls, 0, "unowned dispose() must never stop live WSL NeroNet");

    // 2. Adopted wsl-linux controller disposed for hot upgrade/reload MUST preserve external WSL NeroNet
    const upgradeDir = createTempDir();
    let upgradeStopCalls = 0;
    const upgradeCtrl = new QqRuntimeController({
      pluginDataDir: upgradeDir,
      wslStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "3922300018",
        rawStatusCode: 200,
      }),
      metadataReader: async () => ({
        webuiPort: 5099,
        botUin: "3922300018",
        localToken: null,
        runtimeWsPort: 3021,
        onebotWsPort: 3001,
        onebotAccessToken: "",
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
      }),
      stopSupervisorOverride: async () => {
        upgradeStopCalls += 1;
      },
    });
    upgradeCtrl.acceptLicense(true);
    upgradeCtrl.updateSettings({
      activeMode: "wsl-linux",
      wslDistro: "Ubuntu-24.04",
      autoStopOnHostExit: true,
    });
    const adoptedUpgrade = await upgradeCtrl.adoptRunningInstanceIfAvailable();
    assert.equal(adoptedUpgrade, true);
    await upgradeCtrl.dispose({ reason: "upgrade" });
    assert.equal(
      upgradeStopCalls,
      0,
      "upgrade dispose must keep WSL NeroNet running for zero-downtime handoff",
    );

    // 3. Adopted wsl-linux controller disposed on actual host_exit with autoStopOnHostExit: true DOES stop cleanly
    const exitDir = createTempDir();
    let exitStopCalls = 0;
    const exitCtrl = new QqRuntimeController({
      pluginDataDir: exitDir,
      wslStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "3922300018",
        rawStatusCode: 200,
      }),
      metadataReader: async () => ({
        webuiPort: 5099,
        botUin: "3922300018",
        localToken: null,
        runtimeWsPort: 3021,
        onebotWsPort: 3001,
        onebotAccessToken: "",
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
      }),
      stopSupervisorOverride: async () => {
        exitStopCalls += 1;
      },
    });
    exitCtrl.acceptLicense(true);
    exitCtrl.updateSettings({
      activeMode: "wsl-linux",
      wslDistro: "Ubuntu-24.04",
      autoStopOnHostExit: true,
    });
    const adoptedExit = await exitCtrl.adoptRunningInstanceIfAvailable();
    assert.equal(adoptedExit, true);
    await exitCtrl.dispose({ reason: "host_exit" });
    assert.equal(
      exitStopCalls,
      1,
      "host_exit dispose must stop owned/adopted WSL NeroNet when autoStopOnHostExit=true",
    );
  });

  test("startStatusPolling detects unexpected NeroNet offline (no fake ready), triggers bounded auto-recovery, and pre-probes on reconnect", async () => {
    const dir = createTempDir();
    let online = true;
    let offlineNotified = 0;
    let restartCalls = 0;

    const ctrl: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      statusPollIntervalMs: 60,
      unexpectedDownRecoveryCooldownMs: 0,
      isOneBotConnected: () => online,
      onRuntimeOffline: () => {
        offlineNotified += 1;
      },
      winStatusProber: async () =>
        online
          ? {
              reachable: true,
              ready: true,
              waitingForLogin: false,
              state: "ready",
              reason: null,
              selfId: "3922300018",
              rawStatusCode: 200,
            }
          : {
              reachable: false,
              ready: false,
              waitingForLogin: false,
              state: "unreachable",
              reason: "ECONNREFUSED",
              selfId: null,
              rawStatusCode: null,
            },
      metadataReader: async () => ({
        webuiPort: 5099,
        botUin: "3922300018",
        localToken: null,
        runtimeWsPort: 3021,
        onebotWsPort: 3001,
        onebotAccessToken: "",
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
      }),
      startModeOverride: async () => {
        restartCalls += 1;
        // Simulate first 2 recovery attempts leaving runtime still unreachable so we verify budget cap!
        const internal = ctrl as unknown as { phase: string };
        internal.phase = "ready";
        return ctrl.getSnapshot();
      },
    });
    try {
      ctrl.acceptLicense(true);
      ctrl.updateSettings({ activeMode: "win-local", autoStartOnLaunch: true });
      const adopted = await ctrl.adoptRunningInstanceIfAvailable();
      assert.equal(adopted, true);
      assert.equal(ctrl.getSnapshot().phase, "ready");

      // Simulate NeroNet unexpectedly stopping
      online = false;
      await new Promise((r) => setTimeout(r, 650));

      assert.ok(offlineNotified >= 1, "onRuntimeOffline must be notified when NeroNet disappears");
      assert.equal(
        restartCalls,
        2,
        "bounded auto-recovery must cap at 2 restarts per 10-minute window",
      );
      assert.equal(
        ctrl.getSnapshot().phase,
        "error",
        "after recovery budget exhausted, controller must transition honestly to error instead of fake ready",
      );
      assert.match(ctrl.getSnapshot().lastError ?? "", /离线/);

      // Manual triggerOneBotReconnect() while NeroNet is offline must pre-probe and auto-restart instead of socket hang up
      const reconnectRes = await ctrl.triggerOneBotReconnect();
      assert.equal(reconnectRes.ok, true);
      assert.equal(reconnectRes.restartedRuntime, true);
      assert.equal(restartCalls, 3);
    } finally {
      await ctrl.dispose();
    }
  });

  test("connectOneBotWithFallback retries authoritative runtimeWsPort once before fallback and skips non-listening static WSL port", async () => {
    const dir = createTempDir();
    const triedUrls: string[] = [];
    let attemptCount = 0;
    const probedStaticPorts: number[] = [];

    const ctrl: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      authoritativePortRetryDelayMs: 10,
      winStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "3922300018",
        rawStatusCode: 200,
      }),
      wslStatusProber: async () => ({
        reachable: true,
        ready: true,
        waitingForLogin: false,
        state: "ready",
        reason: null,
        selfId: "3922300018",
        rawStatusCode: 200,
      }),
      wslPortListeningProber: async (_distro, port) => {
        probedStaticPorts.push(port);
        return false; // static 3001 is NOT listening
      },
      metadataReader: async () => ({
        webuiPort: 5099,
        botUin: "3922300018",
        localToken: null,
        runtimeWsPort: 3021,
        onebotWsPort: 3001,
        onebotAccessToken: "",
        initialPassword: null,
        passwordChanged: true,
        passwordFilePath: null,
      }),
      onReadyForOneBot: async (wsUrl) => {
        triedUrls.push(wsUrl);
        attemptCount += 1;
        if (attemptCount === 1) {
          throw new Error("socket hang up");
        }
      },
    });
    try {
      ctrl.acceptLicense(true);
      ctrl.updateSettings({ activeMode: "win-local", winLocalWsPort: 3021 });
      const res = await ctrl.triggerOneBotReconnect();
      assert.equal(res.ok, true);
      assert.equal(res.logicalWsUrl, "ws://127.0.0.1:3021");
      assert.deepEqual(
        triedUrls,
        ["ws://127.0.0.1:3021", "ws://127.0.0.1:3021"],
        "must retry authoritative port 3021 once instead of immediately switching to dead 3001",
      );
      assert.deepEqual(probedStaticPorts, []);
    } finally {
      await ctrl.dispose();
    }
  });

  test("OneBotWsBridge fires onClose strictly once on peer WS Close frame, stays isReconnecting() during in-flight handshake, and hardens WSL TCP bridge script", async () => {
    const wslTcpScript = buildWslTcpBridgeBashScript(3021);
    assert.match(wslTcpScript, /setKeepAlive\(true,\s*15000\)/);
    assert.match(wslTcpScript, /process\.stderr\.write/);

    // Spin up a minimal RFC 6455 WS server that accepts upgrade then sends a Close frame (0x88 0x00) + destroys socket
    const wsSockets = new Set<net.Socket>();
    const wsServer = http.createServer();
    wsServer.on("upgrade", (req, socket) => {
      wsSockets.add(socket as net.Socket);
      socket.on("close", () => wsSockets.delete(socket as net.Socket));
      const key = req.headers["sec-websocket-key"];
      const accept = createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "\r\n",
        ].join("\r\n"),
      );
      setTimeout(() => {
        // Send unmasked Close frame (opcode 0x08) then end TCP socket
        socket.write(Buffer.from([0x88, 0x00]));
        socket.end();
      }, 30);
    });
    await new Promise<void>((resolveListen) =>
      wsServer.listen(0, "127.0.0.1", () => resolveListen()),
    );
    const wsPort = (wsServer.address() as net.AddressInfo).port;

    let closeCount = 0;
    const bridge = new OneBotWsBridge(
      {
        mode: "forward-ws",
        wsUrl: `ws://127.0.0.1:${wsPort}`,
        ownerQqId: "123456789",
        authorizedGroups: [],
      },
      {
        autoReconnect: false,
        onClose: () => {
          closeCount += 1;
        },
      },
    );
    try {
      await bridge.connect();
      await new Promise((r) => setTimeout(r, 140));
      assert.equal(
        closeCount,
        1,
        "onClose must fire strictly once even when peer sends Close frame + TCP FIN",
      );
    } finally {
      await bridge.close();
      for (const s of wsSockets) s.destroy();
      wsServer.closeAllConnections?.();
      await new Promise<void>((resolveClose) => wsServer.close(() => resolveClose()));
    }

    // Verify isReconnecting() stays true continuously while an async reconnect handshake is in-flight
    const slowSockets = new Set<net.Socket>();
    const slowServer = net.createServer((sock) => {
      slowSockets.add(sock);
      sock.on("close", () => slowSockets.delete(sock));
    });
    await new Promise<void>((resolveListen) =>
      slowServer.listen(0, "127.0.0.1", () => resolveListen()),
    );
    const slowPort = (slowServer.address() as net.AddressInfo).port;

    const reconnectBridge = new OneBotWsBridge(
      {
        mode: "forward-ws",
        wsUrl: `ws://127.0.0.1:${slowPort}`,
        ownerQqId: "123456789",
        authorizedGroups: [],
        reconnectIntervalMs: 500,
      },
      {
        autoReconnect: true,
        handshakeTimeoutMs: 600,
      },
    );
    try {
      // Kick off reconnect timer internally and sample across both waiting & in-flight handshake window
      (
        reconnectBridge as unknown as { scheduleForwardReconnect: () => void }
      ).scheduleForwardReconnect();
      assert.equal(
        reconnectBridge.isReconnecting(),
        true,
        "isReconnecting must be true while backoff timer pending",
      );
      await new Promise((r) => setTimeout(r, 620));
      assert.equal(
        reconnectBridge.isReconnecting(),
        true,
        "isReconnecting must remain true while connectForwardWs() handshake is in-flight",
      );
    } finally {
      await reconnectBridge.close();
      for (const s of slowSockets) s.destroy();
      await new Promise<void>((resolveClose) => slowServer.close(() => resolveClose()));
    }
  });

  test("ephemeral WSL tunnel ports never pollute config.wsUrl or onebot-config.json, and legacy polluted configs auto-heal on startup", async () => {
    assert.equal(isLikelyEphemeralLoopbackWsUrl("ws://127.0.0.1:56325"), true);
    assert.equal(isLikelyEphemeralLoopbackWsUrl("ws://127.0.0.1:54733"), true);
    assert.equal(isLikelyEphemeralLoopbackWsUrl("ws://127.0.0.1:3021"), false);
    assert.equal(isLikelyEphemeralLoopbackWsUrl("ws://127.0.0.1:3001"), false);

    // 1. Pre-seed a legacy polluted onebot-config.json (ws://127.0.0.1:54733) in wsl-linux mode
    const dir = createTempDir();
    mkdirSync(join(dir, "runtime-data"), { recursive: true });
    writeFileSync(
      join(dir, "runtime-data", "mode-settings.json"),
      JSON.stringify({ activeMode: "wsl-linux", wslDistro: "Ubuntu-24.04", wslWsPort: 3021 }),
      "utf8",
    );
    writeFileSync(
      join(dir, "onebot-config.json"),
      JSON.stringify({
        mode: "forward-ws",
        wsUrl: "ws://127.0.0.1:54733",
        ownerQqId: "1661715118",
        authorizedGroups: ["945310176"],
        implementation: "neronet",
      }),
      "utf8",
    );

    const credMap = new Map<string, string>();
    const ctx = {
      manifest,
      realm: "daemon" as const,
      distribution: "managed" as const,
      dataDir: dir,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      effect: () => {},
      credentials: {
        get: async (k: string) => credMap.get(k) ?? null,
        set: async (k: string, v: string) => {
          credMap.set(k, v);
        },
        delete: async (k: string) => {
          credMap.delete(k);
        },
      },
    };

    const runtime = new QqPluginRuntime(ctx, { autoAdoptRunning: false });
    try {
      // Self-healed immediately on load
      assert.equal(runtime.getStatus().config.wsUrl, "ws://127.0.0.1:3021");
      assert.equal(runtime.getStatus().config.ownerQqId, "1661715118");
      assert.deepEqual(runtime.getStatus().config.authorizedGroups, ["945310176"]);
      const diskAfterHeal = JSON.parse(readFileSync(join(dir, "onebot-config.json"), "utf8")) as {
        wsUrl: string;
      };
      assert.equal(diskAfterHeal.wsUrl, "ws://127.0.0.1:3021");

      // 2. Two consecutive ephemeral tunnel callbacks MUST keep config.wsUrl & disk file at 3021
      //    while exposing activeTransportWsUrl separately
      const mockWsSockets = new Set<net.Socket>();
      const mockWsServer = http.createServer();
      mockWsServer.on("upgrade", (req, socket) => {
        mockWsSockets.add(socket as net.Socket);
        socket.on("close", () => mockWsSockets.delete(socket as net.Socket));
        const key = req.headers["sec-websocket-key"];
        const accept = createHash("sha1")
          .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
          .digest("base64");
        socket.write(
          [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "\r\n",
          ].join("\r\n"),
        );
      });
      await new Promise<void>((resolveListen) =>
        mockWsServer.listen(0, "127.0.0.1", () => resolveListen()),
      );
      const mockPort = (mockWsServer.address() as net.AddressInfo).port;
      try {
        const ctrlInternal = runtime.getController() as unknown as {
          onReadyForOneBot?: (
            wsUrl: string,
            selfId: string | null,
            accessToken?: string | null,
            options?: { force?: boolean; isEphemeralTunnel?: boolean; logicalWsPort?: number },
          ) => Promise<void>;
        };
        await ctrlInternal.onReadyForOneBot?.(`ws://127.0.0.1:${mockPort}`, "3922300018", "", {
          force: true,
          isEphemeralTunnel: true,
          logicalWsPort: 3021,
        });
        await ctrlInternal.onReadyForOneBot?.(`ws://127.0.0.1:${mockPort}`, "3922300018", "", {
          force: true,
          isEphemeralTunnel: true,
          logicalWsPort: 3021,
        });

        const snap = runtime.getStatus();
        assert.equal(snap.wsConnected, true);
        assert.equal(snap.config.wsUrl, "ws://127.0.0.1:3021");
        assert.equal(snap.activeTransportWsUrl, `ws://127.0.0.1:${mockPort}`);
        assert.equal(snap.isEphemeralTunnel, true);
        const diskAfterTunnel = JSON.parse(
          readFileSync(join(dir, "onebot-config.json"), "utf8"),
        ) as { wsUrl: string };
        assert.equal(diskAfterTunnel.wsUrl, "ws://127.0.0.1:3021");
      } finally {
        await runtime.dispose();
        for (const s of mockWsSockets) s.destroy();
        mockWsServer.closeAllConnections?.();
        await new Promise<void>((resolveClose) => mockWsServer.close(() => resolveClose()));
      }
    } finally {
      await runtime.dispose();
    }
  });

  test("sendPrivateToOwner self-heals during brief transient OneBot WS drop when runtime is ready", async () => {
    const dir = createTempDir();
    const sentPayloads: string[] = [];
    const credMap = new Map<string, string>();
    const ctx = {
      manifest,
      realm: "daemon" as const,
      distribution: "managed" as const,
      dataDir: dir,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      effect: () => {},
      credentials: {
        get: async (k: string) => credMap.get(k) ?? null,
        set: async (k: string, v: string) => {
          credMap.set(k, v);
        },
        delete: async (k: string) => {
          credMap.delete(k);
        },
      },
    };
    const runtime = new QqPluginRuntime(ctx, {
      autoAdoptRunning: false,
      initialConfig: {
        mode: "forward-ws",
        wsUrl: "ws://127.0.0.1:3021",
        ownerQqId: "1661715118",
        authorizedGroups: ["945310176"],
      },
    });
    try {
      let connected = false;
      const fakeBridge = {
        isConnected: () => connected,
        isReconnecting: () => !connected,
        sendAction: (payload: unknown) => {
          sentPayloads.push(JSON.stringify(payload));
        },
        callAction: async (action: string, params: Record<string, unknown>) => {
          sentPayloads.push(JSON.stringify({ action, params }));
          return { status: "ok", retcode: 0, data: { message_id: 999 } };
        },
        close: async () => undefined,
      };
      (runtime as unknown as { wsBridge: unknown }).wsBridge = fakeBridge;
      (runtime.getController() as unknown as { phase: string }).phase = "ready";

      // Simulate brief transient drop recovering after 220ms
      setTimeout(() => {
        connected = true;
      }, 220);

      const res = await runtime.sendPrivateToOwner("重连后自动送达啦～", {
        segmented: false,
        immediate: true,
      });
      assert.equal(res.ok, true);
      assert.ok(sentPayloads.some((p) => p.includes("重连后自动送达啦")));
    } finally {
      await runtime.dispose();
    }
  });

  test("Stage 2 linux-native mode: workdir isolation (.prismux-qq-linux), test guard, env report & autostart readiness", async () => {
    // 1. Native Linux bash exec is blocked under node --test just like live wsl.exe
    assert.equal(isLiveLinuxNativeBlockedByTestGuard(), true);
    await assert.rejects(
      () =>
        execLinuxBashScript({
          transport: { kind: "native" },
          script: "echo should-be-blocked",
        }),
      /LIVE_LINUX_NATIVE_BLOCKED_IN_TEST/,
    );
    assert.deepEqual(buildNativeLinuxBashArgs({ login: true }), ["-l", "-s"]);
    assert.deepEqual(buildNativeLinuxBashArgs({ login: false }), ["-s"]);

    // 2. Linux-native scripts isolate cleanly under ~/.prismux-qq-linux (separate from ~/.prismux-qq-wsl)
    const guard = buildLinuxWorkdirGuardLines(".prismux-qq-linux").join("\n");
    assert.match(guard, /\.prismux-qq-linux/);
    assert.doesNotMatch(guard, /\.prismux-qq-wsl/);

    const launch = buildLinuxNativeLaunchSpec({ display: ":98", wsPort: 3021, httpPort: 3020 });
    assert.equal(launch.distro, "linux-native");
    assert.match(launch.script, /\.prismux-qq-linux/);
    assert.match(launch.script, /NERONET_LINUX_NOT_INSTALLED/);
    assert.doesNotMatch(launch.script, /\.wslconfig/);

    const stopScript = buildWslStopNeroNetScript(".prismux-qq-linux");
    assert.match(stopScript, /\.prismux-qq-linux/);

    const provScript = buildWslProvisionScript({
      workdirName: ".prismux-qq-linux",
      wslNeroNetTarballPath: "/tmp/neronet.tar.gz",
      linuxQqDebUrl: null,
      installXvfb: true,
      installLinuxQq: false,
      installNeroNet: true,
    });
    assert.match(provScript, /\.prismux-qq-linux/);

    const qrScript = buildWslXvfbQrCaptureScript(":99", ".prismux-qq-linux");
    assert.match(qrScript, /\.prismux-qq-linux/);

    // 3. Environment report marks linux-native ready/needs_setup on Linux and unavailable on win32/darwin
    const linuxReadyEnv = await buildQqEnvironmentReport({
      platformOverride: "linux",
      neronetWinInstalled: false,
      neronetWinDir: "/tmp/unused",
      linuxNativeInspector: async () => ({
        distro: "linux-native",
        hasNode24: true,
        nodeVersion: "v24.14.0",
        hasXvfb: true,
        hasLinuxQq: true,
        hasCaptureTool: true,
        hasNeroNet: true,
      }),
    });
    assert.equal(linuxReadyEnv.modes["linux-native"].available, true);
    assert.equal(linuxReadyEnv.modes["linux-native"].readiness, "ready");
    assert.equal(linuxReadyEnv.modes["wsl-linux"].available, false);
    assert.equal(linuxReadyEnv.modes["external-onebot"].available, true);

    const macEnv = await buildQqEnvironmentReport({
      platformOverride: "darwin",
      neronetWinInstalled: false,
      neronetWinDir: "/tmp/unused",
    });
    assert.equal(macEnv.modes["linux-native"].available, false);
    assert.equal(macEnv.modes["external-onebot"].available, true);

    // 4. QqRuntimeController persists linux-native settings and validates autostart readiness via linuxNativeDependencyInspector
    const dir = createTempDir();
    let startedMode: string | null = null;
    const ctrl: QqRuntimeController = new QqRuntimeController({
      pluginDataDir: dir,
      winStatusProber: async () => ({
        reachable: false,
        ready: false,
        waitingForLogin: false,
        state: "unreachable",
        reason: null,
        selfId: null,
        rawStatusCode: null,
      }),
      linuxNativeDependencyInspector: async () => ({
        distro: "linux-native",
        hasNode24: true,
        nodeVersion: "v24.14.0",
        hasXvfb: true,
        hasLinuxQq: true,
        hasCaptureTool: true,
        hasNeroNet: true,
      }),
      startModeOverride: async (mode) => {
        startedMode = mode;
        return ctrl.getSnapshot();
      },
    });
    try {
      ctrl.acceptLicense(true);
      ctrl.updateSettings({ activeMode: "linux-native", autoStartOnLaunch: true });
      assert.equal(ctrl.getSettings().activeMode, "linux-native");
      assert.match(ctrl.resolveEffectiveDataDir("linux-native") ?? "", /\.prismux-qq-linux/);
      const res = await ctrl.autoStartIfConfigured();
      assert.equal(res.started, true);
      assert.equal(startedMode, "linux-native");
    } finally {
      await ctrl.dispose();
    }
  });
});
