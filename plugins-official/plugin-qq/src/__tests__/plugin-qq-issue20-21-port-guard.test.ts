import assert from "node:assert/strict";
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
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import type { PluginContext } from "@prismux/protocol";
import {
  applyWithOptions,
  backupAndRemoveAccountBindingFile,
  buildAccountMismatchInfo,
  buildWinIsolatedSandboxSpec,
  buildWslLaunchSpec,
  buildWslPortSnapshotScript,
  buildWslRebindAccountBindingScript,
  buildWslXvfbBlankScreenDiagScript,
  buildWslXvfbInteractScript,
  buildWslXvfbQrCaptureScript,
  classifyPortOwnerProcess,
  collectAncestorPids,
  detectAccountMismatchInLogLine,
  detectAccountMismatchInStatusProbe,
  ensureWinIsolatedSandboxDirs,
  execWslBashScript,
  listWslDistros,
  manifest,
  parseLinuxPsOutput,
  parseLinuxSsListeningOutput,
  parseNeroNetStatusProbePayload,
  parseWindowsNetstatListeningPids,
  parseWindowsWin32ProcessJson,
  portOwnershipGuard,
  QqRuntimeController,
  readBoundUinFromDataDir,
  sanitizeWslDisplay,
  WslWebUiProxy,
} from "../index.js";

describe("@prismux/plugin-qq Issue #20 / Issue #21 / M2 port ownership & WSL anti-false-online", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("Issue #20: detects NERONET_ACCOUNT_MISMATCH / startupRejected in logs and /status, reads boundUin, and enforces safe 2-step rebind without touching ownerQqId or desktop QQ", async () => {
    // 1. Log & /status mismatch parsers
    const logSig1 = detectAccountMismatchInLogLine(
      "[NeroNet] ERROR NERONET_ACCOUNT_MISMATCH boundUin=3922300018 detectedUin=1661715118 startupRejected=true",
    );
    assert.ok(logSig1?.matched);
    assert.equal(logSig1?.boundUin, "3922300018");
    assert.equal(logSig1?.detectedUin, "1661715118");

    const logSig2 = detectAccountMismatchInLogLine(
      '{"code":"account-mismatch","expectedUin":"88001122","actualUin":"99001122","startupRejected":true}',
    );
    assert.ok(logSig2?.matched);
    assert.equal(logSig2?.boundUin, "88001122");
    assert.equal(logSig2?.detectedUin, "99001122");

    const probeMismatch = parseNeroNetStatusProbePayload(
      409,
      JSON.stringify({
        state: "error",
        startupRejected: true,
        code: "NERONET_ACCOUNT_MISMATCH",
        boundUin: "3922300018",
        detectedUin: "1661715118",
        message: "account-mismatch",
      }),
    );
    assert.equal(probeMismatch.reachable, true);
    assert.equal(probeMismatch.ready, false);
    assert.equal(probeMismatch.startupRejected, true);
    const probeSig = detectAccountMismatchInStatusProbe(probeMismatch);
    assert.ok(probeSig?.matched);
    assert.equal(probeSig?.boundUin, "3922300018");
    assert.equal(probeSig?.detectedUin, "1661715118");

    // 2. End-to-end controller + plugin route POST /plugins/qq/rebind-bot
    const pluginDataDir = mkdtempSync(join(tmpdir(), "pmx-qq-issue20-"));
    tempDirs.push(pluginDataDir);

    // Prepare win-local NeroNet data dir with account-binding.json and unrelated user files
    const routes = new Map<
      string,
      (body?: unknown, meta?: unknown) => Promise<unknown> | unknown
    >();
    const disposers: Array<() => Promise<void> | void> = [];
    const credMap = new Map<string, string>();
    const ctx: PluginContext = {
      manifest,
      realm: "daemon",
      distribution: "managed",
      dataDir: pluginDataDir,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      effect: (fn) => {
        disposers.push(fn);
      },
      registerRoute: (method, path, handler) => {
        routes.set(
          `${method.toUpperCase()} ${path}`,
          handler as (body?: unknown, meta?: unknown) => Promise<unknown> | unknown,
        );
      },
      credentials: {
        get: async (k) => credMap.get(k) ?? null,
        set: async (k, v) => {
          credMap.set(k, v);
        },
        delete: async (k) => {
          credMap.delete(k);
        },
      },
    };

    const runtime = applyWithOptions(ctx, { pluginDataDir, autoAdoptRunning: false });
    try {
      // Configure ownerQqId whitelist + authorizedGroups (must remain 100% untouched by rebind!)
      await runtime.configure({
        mode: "forward-ws",
        wsUrl: "ws://127.0.0.1:3001",
        ownerQqId: "1661715118",
        authorizedGroups: ["555666777"],
        botQqId: "3922300018",
        accessToken: "keep-my-secret-token",
      });

      const controller = runtime.getController();
      // Explicitly select win-local so the test stays deterministic on Linux/macOS CI
      // where default activeMode is "external-onebot".
      controller.updateSettings({ activeMode: "win-local" });
      const effectiveDataDir = controller.resolveEffectiveDataDir("win-local")!;
      mkdirSync(effectiveDataDir, { recursive: true });
      const bindingFile = join(effectiveDataDir, "account-binding.json");
      const desktopKeepFile = join(pluginDataDir, "personal-desktop-qq-marker.txt");
      writeFileSync(bindingFile, JSON.stringify({ uin: "3922300018" }), "utf8");
      writeFileSync(desktopKeepFile, "do-not-touch", "utf8");

      assert.equal(readBoundUinFromDataDir(effectiveDataDir).boundUin, "3922300018");

      // Simulate real-time log emitting account mismatch without explicit boundUin in the log text;
      // controller must read boundUin from data/account-binding.json and enter error state immediately.
      controller.inspectLogLineForDiagnostics(
        "[NeroNet] FATAL NERONET_ACCOUNT_MISMATCH detectedUin=1661715118",
        "win-local",
      );

      const snapAfterMismatch = controller.getSnapshot();
      assert.equal(snapAfterMismatch.phase, "error");
      assert.equal(snapAfterMismatch.accountMismatch?.detected, true);
      assert.equal(snapAfterMismatch.accountMismatch?.boundUin, "3922300018");
      assert.equal(snapAfterMismatch.accountMismatch?.detectedUin, "1661715118");
      assert.equal(snapAfterMismatch.accountMismatch?.dataDir, effectiveDataDir);
      assert.equal(snapAfterMismatch.accountMismatch?.mode, "win-local");
      assert.equal(
        snapAfterMismatch.effectiveRuntimeDiagnostics?.effectiveDataDir,
        effectiveDataDir,
      );
      assert.equal(snapAfterMismatch.effectiveRuntimeDiagnostics?.boundUin, "3922300018");

      // Route POST /plugins/qq/rebind-bot MUST reject missing or false confirm with HTTP 400
      const rebindHandler = routes.get("POST /plugins/qq/rebind-bot");
      assert.ok(rebindHandler, "POST /plugins/qq/rebind-bot route must be registered");

      const rejectedNoBody = (await rebindHandler(undefined)) as {
        statusCode?: number;
        body?: { ok?: boolean; code?: string };
      };
      assert.equal(rejectedNoBody.statusCode, 400);
      assert.equal(rejectedNoBody.body?.ok, false);
      assert.equal(rejectedNoBody.body?.code, "REBIND_CONFIRM_REQUIRED");
      assert.equal(existsSync(bindingFile), true, "rejected rebind must not remove binding file");

      const rejectedFalse = (await rebindHandler({ confirm: false })) as {
        statusCode?: number;
        body?: { ok?: boolean };
      };
      assert.equal(rejectedFalse.statusCode, 400);
      assert.equal(existsSync(bindingFile), true);

      // Route with confirm: true backs up account-binding.json -> account-binding.json.bak.<ts> and clears mismatch
      const rebindRes = (await rebindHandler({ confirm: true })) as {
        ok: boolean;
        backedUp: boolean;
        backupPath: string | null;
        previousBoundUin: string | null;
        runtime: { phase: string; accountMismatch: unknown };
      };
      assert.equal(rebindRes.ok, true);
      assert.equal(rebindRes.backedUp, true);
      assert.equal(rebindRes.previousBoundUin, "3922300018");
      assert.ok(
        rebindRes.backupPath && /account-binding\.json\.bak\.\d+$/.test(rebindRes.backupPath),
      );
      assert.equal(existsSync(bindingFile), false, "original account-binding.json must be removed");
      assert.equal(existsSync(rebindRes.backupPath!), true, "backup file must exist");
      assert.equal(rebindRes.runtime.phase, "stopped");
      assert.equal(rebindRes.runtime.accountMismatch, null);

      // Verify ownerQqId whitelist, authorizedGroups, accessToken, and unrelated files are 100% untouched!
      const statusAfter = runtime.getStatus();
      assert.equal(statusAfter.config.ownerQqId, "1661715118");
      assert.deepEqual(statusAfter.config.authorizedGroups, ["555666777"]);
      assert.equal(statusAfter.config.hasAccessToken, true);
      assert.equal(statusAfter.config.botQqId, undefined);
      assert.equal(readFileSync(desktopKeepFile, "utf8"), "do-not-touch");
    } finally {
      for (const fn of disposers) await fn();
    }

    // Also test direct backupAndRemoveAccountBindingFile when nested under data/
    const isoDir = mkdtempSync(join(tmpdir(), "pmx-qq-rebind-iso-"));
    tempDirs.push(isoDir);
    mkdirSync(join(isoDir, "data"), { recursive: true });
    writeFileSync(
      join(isoDir, "data", "account-binding.json"),
      JSON.stringify({ uin: "22334455" }),
      "utf8",
    );
    const isoBackup = backupAndRemoveAccountBindingFile(isoDir, 1733312000000);
    assert.equal(isoBackup.backedUp, true);
    assert.equal(isoBackup.previousBoundUin, "22334455");
    assert.equal(existsSync(join(isoDir, "data", "account-binding.json")), false);
    assert.equal(existsSync(join(isoDir, "data", "account-binding.json.bak.1733312000000")), true);

    const mismatchInfo = buildAccountMismatchInfo({
      mode: "win-isolated",
      dataDir: isoDir,
      boundUin: "22334455",
      detectedUin: "99887766",
    });
    assert.match(mismatchInfo.message, /22334455/);
    assert.match(mismatchInfo.message, /99887766/);
  });

  test("Issue #20: hardens win-isolated sandbox env vars (SystemRoot/WINDIR/HOMEDRIVE/HOMEPATH/AppData) and pre-creates AppData\\Roaming & AppData\\Local", () => {
    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-sandbox-"));
    tempDirs.push(dir);
    const spec = buildWinIsolatedSandboxSpec({
      pluginRuntimeDataDir: dir,
      qqExecutable: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
      excludedPersonalPids: [1001],
      baseEnv: {
        PATH: "C:\\Windows\\System32",
        windir: "C:\\Windows",
        systemroot: "C:\\Windows",
        USERPROFILE: "C:\\Users\\PersonalUser",
        AppData: "C:\\Users\\PersonalUser\\AppData\\Roaming",
      },
    });

    assert.equal(spec.env["SystemRoot"], "C:\\Windows");
    assert.equal(spec.env["WINDIR"], "C:\\Windows");
    assert.ok(spec.env["HOMEDRIVE"] && /^[A-Z]:$/.test(spec.env["HOMEDRIVE"]));
    assert.ok(spec.env["HOMEPATH"] && spec.env["HOMEPATH"].length > 1);
    assert.equal(spec.env["USERPROFILE"], spec.userProfileDir);
    assert.equal(spec.env["APPDATA"], spec.appDataDir);
    assert.equal(spec.env["LOCALAPPDATA"], spec.localAppDataDir);
    assert.equal(spec.env["TEMP"], spec.tempDir);
    assert.equal(spec.env["TMP"], spec.tempDir);
    assert.ok(spec.appDataDir.endsWith(join("AppData", "Roaming")));
    assert.ok(spec.localAppDataDir.endsWith(join("AppData", "Local")));
    // Duplicate differently-cased Windows keys must be cleaned up
    assert.equal(spec.env["windir"], undefined);
    assert.equal(spec.env["systemroot"], undefined);
    assert.equal(spec.env["AppData"], undefined);

    ensureWinIsolatedSandboxDirs(spec);
    assert.equal(existsSync(spec.appDataDir), true);
    assert.equal(existsSync(spec.localAppDataDir), true);
    assert.equal(existsSync(spec.tempDir), true);
    assert.equal(existsSync(spec.neronetHomeDir), true);
    assert.ok(readdirSync(join(spec.userProfileDir, "AppData")).includes("Roaming"));
    assert.ok(readdirSync(join(spec.userProfileDir, "AppData")).includes("Local"));
  });

  test("Issue #21: WSL launch detects read-only /tmp/.X11-unix, falls back to Xvfb TCP (127.0.0.1:99 / port 6099), persists effective-display, and qrCapture accepts 127.0.0.1:99", async () => {
    const spec = buildWslLaunchSpec({
      distro: "Ubuntu-24.04",
      display: ":99",
      statusPort: 5100,
      wsPort: 3021,
      httpPort: 3020,
    });

    // Checks /tmp/.X11-unix existence & writability before standard Unix socket launch
    assert.match(spec.script, /\[ -d \/tmp\/\.X11-unix \] && \[ -w \/tmp\/\.X11-unix \]/);
    // Verifies real Xvfb liveness via kill -0 $XVFB_PID instead of blindly waiting on lock file
    assert.match(spec.script, /kill -0 "\$XVFB_PID"/);
    // Automatic fallback to TCP mode with exact required command flags
    assert.match(
      spec.script,
      /setsid Xvfb :99 -screen 0 1280x800x24 -nolisten unix -listen tcp >"\$\{WORKDIR:\?\}\/logs\/xvfb\.log" 2>&1 <\/dev\/null &/,
    );
    // Checks TCP port 6099 (6000 + 99) and switches DISPLAY to 127.0.0.1:99
    assert.match(spec.script, /pmx_probe_tcp_port 6099/);
    assert.match(spec.script, /PMX_EFFECTIVE_DISPLAY="127\.0\.0\.1:99"/);
    // Persists effective-display to ${WORKDIR}/runtime/effective-display
    assert.match(spec.script, /\$\{WORKDIR:\?\}\/runtime\/effective-display/);
    // Emits XVFB_START_FAILED with WSLg :0 & .wslconfig guiApplications=false diagnosis when both fail
    assert.match(spec.script, /XVFB_START_FAILED:/);
    assert.match(spec.script, /guiApplications=false/);
    assert.match(spec.script, /WSLg :0/);

    // Display sanitizer accepts both :99 and 127.0.0.1:99 while rejecting unsafe inputs
    assert.equal(sanitizeWslDisplay(":99"), ":99");
    assert.equal(sanitizeWslDisplay("127.0.0.1:99"), "127.0.0.1:99");
    assert.equal(sanitizeWslDisplay("127.0.0.1:0"), "127.0.0.1:0");
    assert.equal(sanitizeWslDisplay("10.0.0.1:99"), ":99");
    assert.equal(sanitizeWslDisplay(":99; rm -rf /"), ":99");

    // Capture, interact, and blank-screen diagnostic scripts accept 127.0.0.1:99 and prioritize effective-display
    const capScript = buildWslXvfbQrCaptureScript("127.0.0.1:99");
    assert.match(capScript, /^export DISPLAY=127\.0\.0\.1:99\n/);
    assert.match(capScript, /\$\{WORKDIR\}\/runtime\/effective-display/);

    const interactScript = buildWslXvfbInteractScript({
      display: "127.0.0.1:99",
      action: "click",
      x: 320,
      y: 240,
    });
    assert.match(interactScript, /^export DISPLAY=127\.0\.0\.1:99\n/);
    assert.match(interactScript, /\$\{WORKDIR\}\/runtime\/effective-display/);

    const blankDiag = buildWslXvfbBlankScreenDiagScript();
    assert.match(blankDiag, /\$\{WORKDIR\}\/runtime\/effective-display/);
    assert.match(blankDiag, /XVFB_RUNNING=/);

    // Real WSL2 bash -n syntax validation if WSL is running
    if (process.platform === "win32") {
      const wslInfo = await listWslDistros();
      const running = wslInfo.distros.find(
        (d) => d.version >= 2 && d.state.toLowerCase() === "running",
      );
      if (running) {
        const scripts = [
          spec.script,
          capScript,
          interactScript,
          blankDiag,
          buildWslRebindAccountBindingScript(),
          buildWslPortSnapshotScript(),
        ];
        for (const s of scripts) {
          await execWslBashScript({
            distro: running.name,
            login: false,
            script: `bash -n <<'__PMX_EOF__'\n${s}\n__PMX_EOF__`,
            timeoutMs: 10_000,
            allowInTest: true,
          });
        }
      }
    }
  });

  test("M2 Port Ownership Guard: pure parsers, hardcoded permanent exclusions (QQ.exe/QQNT/PID<=4/ancestors), graceful same-kind release, and non-destructive foreign avoidance", async () => {
    // 1. Windows netstat & Win32_Process pure parsers
    const netstatSample = [
      "Active Connections",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    127.0.0.1:5100         0.0.0.0:0              LISTENING       12345",
      "  TCP    [::1]:3001             [::]:0                 LISTENING       23456",
      "  TCP    127.0.0.1:3001         127.0.0.1:59001        ESTABLISHED     23456",
      "  TCP    0.0.0.0:15099          0.0.0.0:0              侦听             34567",
    ].join("\r\n");
    const winPorts = parseWindowsNetstatListeningPids(netstatSample);
    assert.deepEqual(winPorts.get(5100), [12345]);
    assert.deepEqual(winPorts.get(3001), [23456]);
    assert.deepEqual(winPorts.get(15099), [34567]);

    const winProcs = parseWindowsWin32ProcessJson(
      JSON.stringify([
        {
          ProcessId: 100,
          ParentProcessId: 4,
          Name: "Prismux.exe",
          CommandLine: "Prismux.exe",
          ExecutablePath: "C:\\Prismux\\Prismux.exe",
        },
        {
          ProcessId: 200,
          ParentProcessId: 100,
          Name: "node.exe",
          CommandLine: "node daemon.js",
          ExecutablePath: "C:\\node.exe",
        },
        {
          ProcessId: 300,
          ParentProcessId: 200,
          Name: "node.exe",
          CommandLine: "node test.js",
          ExecutablePath: "C:\\node.exe",
        },
      ]),
    );
    const parentMap = new Map<number, number>();
    for (const [p, r] of winProcs.entries()) parentMap.set(p, r.parentPid);
    const ancestors = collectAncestorPids(300, parentMap);
    assert.equal(ancestors.has(300), true);
    assert.equal(ancestors.has(200), true);
    assert.equal(ancestors.has(100), true);
    assert.equal(ancestors.has(4), true);

    // 2. Linux ss & ps pure parsers
    const ssSample = [
      'LISTEN 0 511 127.0.0.1:5100 0.0.0.0:* users:(("node",pid=4123,fd=21))',
      'LISTEN 0 128 [::1]:3021 [::]:* users:(("python3",pid=889,fd=4))',
    ].join("\n");
    const ssMap = parseLinuxSsListeningOutput(ssSample);
    assert.deepEqual(ssMap.get(5100), [{ pid: 4123, processName: "node" }]);
    assert.deepEqual(ssMap.get(3021), [{ pid: 889, processName: "python3" }]);

    const psSample = [
      " 4123  4100 node            /home/fish/.prismux-qq-wsl/neronet/node /home/fish/.prismux-qq-wsl/neronet/app/index.mjs",
      "  889     1 python3         python3 -m http.server 3021",
    ].join("\n");
    const psMap = parseLinuxPsOutput(psSample);
    assert.equal(psMap.get(4123)?.comm, "node");
    assert.match(psMap.get(4123)?.args ?? "", /neronet\/app\/index\.mjs/);

    // 3. Hardcoded permanent exclusions vs same_kind vs foreign
    assert.equal(
      classifyPortOwnerProcess({
        port: 5100,
        pid: 4,
        processName: "System",
        commandLine: "neronet",
        scope: "windows",
      }).classification,
      "protected",
    );
    assert.equal(
      classifyPortOwnerProcess({
        port: 3001,
        pid: 9001,
        processName: "QQ.exe",
        commandLine: '"C:\\Program Files\\Tencent\\QQNT\\QQ.exe" neronet',
        executablePath: "C:\\Program Files\\Tencent\\QQNT\\QQ.exe",
        scope: "windows",
      }).classification,
      "protected",
    );
    assert.equal(
      classifyPortOwnerProcess({
        port: 3001,
        pid: 9002,
        processName: "QQNT",
        commandLine: "/opt/QQ/qq",
        scope: "wsl",
      }).classification,
      "protected",
    );
    assert.equal(
      classifyPortOwnerProcess(
        {
          port: 3001,
          pid: 200,
          processName: "node.exe",
          commandLine: "node neronet",
          scope: "windows",
        },
        { currentPid: 300, ancestorPids: ancestors },
      ).classification,
      "protected",
    );
    assert.equal(
      classifyPortOwnerProcess({
        port: 5100,
        pid: 4123,
        processName: "node",
        commandLine:
          "/home/fish/.prismux-qq-wsl/neronet/node /home/fish/.prismux-qq-wsl/neronet/app/index.mjs",
        scope: "wsl",
      }).classification,
      "same_kind",
    );
    assert.equal(
      classifyPortOwnerProcess({
        port: 5100,
        pid: 12345,
        processName: "python.exe",
        commandLine: "python -m flask run --port 5100",
        executablePath: "C:\\Python312\\python.exe",
        scope: "windows",
      }).classification,
      "foreign",
    );

    // 4. Preflight: same-kind graceful release succeeds without force-kill
    let gracefulCalls = 0;
    let forceKillCalls = 0;
    let sameKindPortFreed = false;
    const sameKindRes = await portOwnershipGuard.preflightPorts(
      [{ name: "statusPort", port: 5100, configurable: false, scope: "windows" }],
      {
        gracefulWaitTimeoutMs: 500,
        pollIntervalMs: 10,
        sleep: async () => {},
        inspectPort: async (port) =>
          sameKindPortFreed
            ? { port, occupied: false, classification: "free", owner: null, reason: "free" }
            : {
                port,
                occupied: true,
                classification: "same_kind",
                owner: {
                  port,
                  pid: 7777,
                  processName: "node.exe",
                  commandLine: "node plugin-data/qq/runtime/neronet/app/index.mjs",
                  scope: "windows",
                },
                reason: "same_kind",
              },
        gracefulStopSameKind: async () => {
          gracefulCalls += 1;
          sameKindPortFreed = true;
        },
        forceKillSameKindPid: async () => {
          forceKillCalls += 1;
          return true;
        },
      },
    );
    assert.equal(sameKindRes.ok, true);
    assert.equal(gracefulCalls, 1);
    assert.equal(forceKillCalls, 0);
    assert.equal(sameKindRes.items[0]?.releasedSameKind, true);

    // 5. Preflight: stuck same-kind triggers targeted force-kill after graceful timeout
    let stuckKilledPid = 0;
    let stuckFreed = false;
    const stuckRes = await portOwnershipGuard.preflightPorts(
      [{ name: "wsPort", port: 3001, configurable: true, scope: "windows" }],
      {
        gracefulWaitTimeoutMs: 25,
        pollIntervalMs: 5,
        sleep: async (ms) => new Promise((r) => setTimeout(r, ms)),
        inspectPort: async (port) =>
          stuckFreed
            ? { port, occupied: false, classification: "free", owner: null, reason: "free" }
            : {
                port,
                occupied: true,
                classification: "same_kind",
                owner: {
                  port,
                  pid: 8888,
                  processName: "node.exe",
                  commandLine: "node neronet/app/index.mjs",
                  scope: "windows",
                },
                reason: "same_kind",
              },
        gracefulStopSameKind: async () => {},
        forceKillSameKindPid: async (pid) => {
          stuckKilledPid = pid;
          stuckFreed = true;
          return true;
        },
      },
    );
    assert.equal(stuckRes.ok, true);
    assert.equal(stuckKilledPid, 8888);
    assert.equal(stuckRes.items[0]?.assignedPort, 3001);

    // 6. Preflight: foreign processes NEVER killed; configurable ports auto-reassign upward; fixed 5100 blocks Windows clearly
    let foreignStopOrKillCount = 0;
    const busyPorts = new Set([3011, 3012, 15099]);
    const foreignConfigurableRes = await portOwnershipGuard.preflightPorts(
      [
        { name: "wsPort", port: 3011, configurable: true, scope: "windows" },
        { name: "webuiProxyPort", port: 15099, configurable: true, scope: "windows" },
      ],
      {
        inspectPort: async (port) =>
          busyPorts.has(port)
            ? {
                port,
                occupied: true,
                classification: "foreign",
                owner: {
                  port,
                  pid: 4242,
                  processName: "nginx.exe",
                  commandLine: "nginx.exe -c conf",
                  scope: "windows",
                },
                reason: "foreign",
              }
            : { port, occupied: false, classification: "free", owner: null, reason: "free" },
        isPortAvailable: async (port) => !busyPorts.has(port),
        gracefulStopSameKind: async () => {
          foreignStopOrKillCount += 1;
        },
        forceKillSameKindPid: async () => {
          foreignStopOrKillCount += 1;
          return true;
        },
      },
    );
    assert.equal(foreignConfigurableRes.ok, true);
    assert.equal(foreignStopOrKillCount, 0, "foreign processes must NEVER be stopped or killed");
    assert.equal(foreignConfigurableRes.items[0]?.reassigned, true);
    assert.equal(foreignConfigurableRes.items[0]?.assignedPort, 3013);
    assert.equal(foreignConfigurableRes.items[0]?.foreignProcess, "nginx.exe (PID 4242)");
    assert.equal(foreignConfigurableRes.items[1]?.reassigned, true);
    assert.equal(foreignConfigurableRes.items[1]?.assignedPort, 15100);
    assert.equal(foreignConfigurableRes.reassignments.length, 2);

    const foreignFixedRes = await portOwnershipGuard.preflightPorts(
      [{ name: "statusPort", port: 5100, configurable: false, scope: "windows" }],
      {
        inspectPort: async (port) => ({
          port,
          occupied: true,
          classification: "foreign",
          owner: {
            port,
            pid: 5151,
            processName: "python.exe",
            commandLine: "python app.py",
            scope: "windows",
          },
          reason: "foreign",
        }),
        forceKillSameKindPid: async () => {
          foreignStopOrKillCount += 1;
          return true;
        },
      },
    );
    assert.equal(foreignFixedRes.ok, false);
    assert.equal(foreignStopOrKillCount, 0);
    assert.match(foreignFixedRes.blockingErrors[0] ?? "", /python\.exe \(PID 5151\)/);
    assert.match(foreignFixedRes.blockingErrors[0] ?? "", /WSL2/);
  });

  test("M2 WSL Anti-False-Online: probeStatusForMode('wsl-linux') exclusively queries WSL and NEVER short-circuits to Windows 127.0.0.1:5100; WslWebUiProxy supports preferWslTunnel", async () => {
    // Spin up a real local Windows HTTP 200 server to prove wsl-linux never short-circuits to host loopback
    const decoyWinServer = http.createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ state: "ready", selfId: "999999999" }));
    });
    await new Promise<void>((r) => decoyWinServer.listen(0, "127.0.0.1", () => r()));
    const decoyPort = (decoyWinServer.address() as { port: number }).port;

    const dir = mkdtempSync(join(tmpdir(), "pmx-qq-wsl-nofalse-"));
    tempDirs.push(dir);
    let winProbeCalls = 0;
    let wslProbeCalls = 0;
    const controller = new QqRuntimeController({
      pluginDataDir: dir,
      winStatusProber: async () => {
        winProbeCalls += 1;
        return {
          reachable: true,
          ready: true,
          waitingForLogin: false,
          state: "ready",
          reason: null,
          selfId: "999999999",
          rawStatusCode: 200,
        };
      },
      wslStatusProber: async (_distro, _port) => {
        wslProbeCalls += 1;
        return {
          reachable: false,
          ready: false,
          waitingForLogin: false,
          state: "unreachable",
          reason: null,
          selfId: null,
          rawStatusCode: null,
        };
      },
    });

    try {
      controller.acceptLicense(true);
      controller.updateSettings({
        activeMode: "wsl-linux",
        wslDistro: "Ubuntu-24.04",
        wslStatusPort: decoyPort,
      });

      const probe = await controller.probeStatusForMode("wsl-linux");
      assert.equal(winProbeCalls, 0, "wsl-linux MUST NEVER probe Windows 127.0.0.1");
      assert.ok(wslProbeCalls >= 1, "wsl-linux MUST exclusively probe inside WSL");
      assert.equal(probe.reachable, false);
      assert.equal(probe.ready, false);

      const adopted = await controller.adoptRunningInstanceIfAvailable();
      assert.equal(
        adopted,
        false,
        "must NOT falsely adopt a Windows server when in wsl-linux mode",
      );
      assert.equal(controller.getSnapshot().phase, "stopped");

      // Verify WslWebUiProxy exposes preferWslTunnel=true
      const proxy = new WslWebUiProxy({
        upstreamPort: 5099,
        preferredLocalPort: 0,
        wslDistro: "Ubuntu-24.04",
        preferWslTunnel: true,
      });
      assert.equal(proxy.isPreferWslTunnel(), true);
      await proxy.close();
    } finally {
      await controller.dispose();
      await new Promise<void>((r) => decoyWinServer.close(() => r()));
    }
  });
});
