// @effect-diagnostics nodeBuiltinImport:off

import { it } from "@effect/vitest";
import * as NodeTls from "node:tls";
import * as NodeCrypto from "node:crypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DesktopHostTelemetryMessage,
  DesktopTelemetryControlMessage,
} from "@prismux/core-contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { describe, expect } from "vite-plus/test";

import {
  makeApplyDesktopShellEnvironmentSnapshot,
  requireDesktopTelemetryWriteProgress,
} from "./DesktopTelemetryReceiver.ts";

describe("DesktopTelemetryReceiver", () => {
  it.live(
    "preserves system and bundled roots when the first snapshot withdraws overlapping extras",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const directory = yield* fs.makeTempDirectoryScoped();
        const certificatePath = path.join(directory, "startup-extra-ca.pem");
        yield* fs.writeFileString(
          certificatePath,
          [...NodeTls.getCACertificates("system"), ...NodeTls.rootCertificates].join("\n"),
        );
        const child = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [
              "--use-bundled-ca",
              "--use-system-ca",
              "--input-type=module",
              "--eval",
              `
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeTls from "node:tls";
import * as Effect from "effect/Effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { makeApplyDesktopShellEnvironmentSnapshot } from ${JSON.stringify(new URL("./DesktopTelemetryReceiver.ts", import.meta.url).href)};
const fingerprints = (certificates) => [...new Set(certificates.map((pem) => new NodeCrypto.X509Certificate(pem).fingerprint256))].sort();
const expected = fingerprints([...NodeTls.getCACertificates("bundled"), ...NodeTls.getCACertificates("system")]);
const applySnapshot = makeApplyDesktopShellEnvironmentSnapshot(process.env, process.platform);
await Effect.runPromise(applySnapshot({
  version: 1,
  type: "shellEnvironment",
  platform: process.platform,
  discovered: true,
  environment: { NODE_EXTRA_CA_CERTS: null },
}).pipe(Effect.provide(NodeServices.layer)));
NodeAssert.equal(process.env.NODE_EXTRA_CA_CERTS, undefined);
NodeAssert.deepEqual(fingerprints(NodeTls.getCACertificates("default")), expected);
`,
            ],
            {
              cwd: path.resolve(import.meta.dirname, "../.."),
              env: { NODE_OPTIONS: "", NODE_EXTRA_CA_CERTS: certificatePath },
            },
          ),
        );
        const result = yield* Effect.all(
          {
            stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
            exitCode: child.exitCode.pipe(Effect.map(Number)),
          },
          { concurrency: "unbounded" },
        );
        expect(result.exitCode, result.stderr).toBe(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("updates live TLS trust when shell certificates arrive after startup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const certificatePath = path.join(directory, "extra-ca.pem");
      const original = NodeTls.getCACertificates("default");
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => NodeTls.setDefaultCACertificates(original)),
      );
      const baseline = NodeTls.rootCertificates[0]!;
      const extra = NodeTls.rootCertificates[1]!;
      const replacement = NodeTls.rootCertificates[2]!;
      NodeTls.setDefaultCACertificates([baseline]);
      yield* fs.writeFileString(certificatePath, `${extra}\n${replacement}`);
      const environment: NodeJS.ProcessEnv = { PRISMUX_DESKTOP_SHELL_DISCOVERY_PENDING: "1" };
      const applySnapshot = makeApplyDesktopShellEnvironmentSnapshot(environment, "darwin");
      const message = {
        version: 1,
        type: "shellEnvironment",
        platform: "darwin",
        discovered: true,
        environment: { NODE_EXTRA_CA_CERTS: certificatePath },
      } as const;
      const fingerprints = (certificates: ReadonlyArray<string>) =>
        certificates.map((pem) => new NodeCrypto.X509Certificate(pem).fingerprint256).sort();
      yield* applySnapshot({ ...message, platform: "win32" });
      expect(fingerprints(NodeTls.getCACertificates("default"))).toEqual(fingerprints([baseline]));
      expect(environment.PRISMUX_DESKTOP_SHELL_DISCOVERY_PENDING).toBe("1");
      yield* applySnapshot(message);
      expect(fingerprints(NodeTls.getCACertificates("default"))).toEqual(
        fingerprints([baseline, extra, replacement]),
      );
      expect(environment.NODE_EXTRA_CA_CERTS).toBe(certificatePath);
      expect(environment.PRISMUX_DESKTOP_SHELL_DISCOVERY_PENDING).toBeUndefined();

      yield* fs.writeFileString(certificatePath, replacement);
      yield* applySnapshot(message);
      expect(fingerprints(NodeTls.getCACertificates("default"))).toEqual(
        fingerprints([baseline, replacement]),
      );

      yield* fs.writeFileString(
        certificatePath,
        "-----BEGIN CERTIFICATE-----\ninvalid\n-----END CERTIFICATE-----",
      );
      yield* applySnapshot(message);
      expect(fingerprints(NodeTls.getCACertificates("default"))).toEqual(
        fingerprints([baseline, replacement]),
      );
      yield* fs.remove(certificatePath);
      const warnings: Array<Logger.Options<unknown>> = [];
      yield* applySnapshot(message).pipe(
        Effect.provide(
          Logger.layer([Logger.make((entry) => warnings.push(entry))], {
            mergeWithExisting: false,
          }),
        ),
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]!.message).toEqual(["Failed to update desktop shell TLS certificates."]);
      expect(Cause.squash(warnings[0]!.cause)).toMatchObject({ _tag: "PlatformError" });
      expect(fingerprints(NodeTls.getCACertificates("default"))).toEqual(
        fingerprints([baseline, replacement]),
      );

      yield* applySnapshot({ ...message, environment: { NODE_EXTRA_CA_CERTS: null } });
      expect(fingerprints(NodeTls.getCACertificates("default"))).toEqual(fingerprints([baseline]));
      expect(environment.NODE_EXTRA_CA_CERTS).toBeUndefined();

      NodeTls.setDefaultCACertificates([]);
      yield* fs.writeFileString(certificatePath, extra);
      const applyOpaqueTrust = makeApplyDesktopShellEnvironmentSnapshot(environment, "darwin");
      yield* applyOpaqueTrust(message);
      expect(NodeTls.getCACertificates("default")).toEqual([]);
      expect(environment.NODE_EXTRA_CA_CERTS).toBe(certificatePath);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { platform: "darwin", discovered: true, applied: true, pending: false },
    { platform: "win32", discovered: true, applied: false, pending: true },
    { platform: "darwin", discovered: false, applied: true, pending: true },
  ])(
    "applies platform=$platform discovered=$discovered with pending=$pending",
    ({ platform, discovered, applied, pending }) =>
      Effect.gen(function* () {
        const environment: NodeJS.ProcessEnv = {
          PATH: "/old/bin",
          JAVA_HOME: "/old/java",
          UNRELATED: "keep",
          PRISMUX_DESKTOP_SHELL_DISCOVERY_PENDING: "1",
        };
        yield* makeApplyDesktopShellEnvironmentSnapshot(
          environment,
          "darwin",
        )({
          version: 1,
          type: "shellEnvironment",
          platform,
          discovered,
          environment: { PATH: "/fresh/bin", JAVA_HOME: null },
        });
        expect(environment).toEqual({
          PATH: applied ? "/fresh/bin" : "/old/bin",
          ...(applied ? {} : { JAVA_HOME: "/old/java" }),
          UNRELATED: "keep",
          ...(pending ? { PRISMUX_DESKTOP_SHELL_DISCOVERY_PENDING: "1" } : {}),
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("models a zero-byte control write as a stalled descriptor", () =>
    Effect.gen(function* () {
      const error = yield* requireDesktopTelemetryWriteProgress(7, 42, 0).pipe(Effect.flip);

      expect(error._tag).toBe("DesktopTelemetryControlStalled");
      expect(error.fd).toBe(7);
      expect(error.remainingBytes).toBe(42);
      expect(error.message).toBe(
        "Desktop telemetry control stalled on fd 7 with 42 bytes remaining.",
      );
      yield* requireDesktopTelemetryWriteProgress(7, 42, 1);
    }),
  );

  it.live(
    "streams bidirectional NDJSON telemetry across real child process fd 4 and fd 5 pipes without premature EOF",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const directory = yield* fs.makeTempDirectoryScoped();
        const encodeTelemetry = Schema.encodeEffect(
          Schema.fromJsonString(DesktopHostTelemetryMessage),
        );
        const decodeControl = Schema.decodeUnknownEffect(
          Schema.fromJsonString(DesktopTelemetryControlMessage),
        );
        const encoder = new TextEncoder();
        const fd4Outbox = yield* Queue.sliding<Uint8Array, Cause.Done>(16);

        const receiverUrl = new URL("./DesktopTelemetryReceiver.ts", import.meta.url).href;
        const configUrl = new URL("../config.ts", import.meta.url).href;
        const settingsUrl = new URL("../serverSettings.ts", import.meta.url).href;

        const childScript = `
import * as NodeAssert from "node:assert/strict";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as DesktopTelemetryReceiver from ${JSON.stringify(receiverUrl)};
import * as ServerConfig from ${JSON.stringify(configUrl)};
import * as ServerSettings from ${JSON.stringify(settingsUrl)};

const program = Effect.scoped(
  Effect.gen(function* () {
    const baseConfig = yield* Effect.service(ServerConfig.ServerConfig).pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), ${JSON.stringify(directory)})),
    );
    const layerConfig = ServerConfig.layer({
      ...baseConfig,
      mode: "desktop",
      desktopTelemetryFd: 4,
      desktopTelemetryControlFd: 5,
    });
    const layerReceiver = DesktopTelemetryReceiver.layer.pipe(
      Layer.provideMerge(layerConfig),
      Layer.provideMerge(ServerSettings.layerTest()),
      Layer.provideMerge(NodeServices.layer),
    );

    yield* Effect.gen(function* () {
      const receiver = yield* DesktopTelemetryReceiver.DesktopTelemetryReceiver;
      const healthSub = yield* receiver.subscribeHealth;
      const snapSub = yield* receiver.subscribe;

      yield* receiver.announceServerReady;

      // Wait until desktopTelemetryHello transitions health to healthy.
      if (healthSub.latest.status !== "healthy") {
        const nextHealthy = yield* healthSub.changes.pipe(
          Stream.filter((h) => h.status === "healthy"),
          Stream.runHead,
          Effect.timeout(Duration.seconds(5)),
        );
        NodeAssert.equal(Option.isSome(nextHealthy), true, "expected healthy after hello");
      }

      // Send diagnostics demand back to parent over fd 5.
      yield* receiver.setDiagnosticsDemand(true);

      // Receive two consecutive desktopTelemetry snapshots over fd 4.
      const received = [];
      if (Option.isSome(snapSub.latest)) {
        received.push(snapSub.latest.value);
      }
      const remaining = Math.max(0, 2 - received.length);
      if (remaining > 0) {
        const more = yield* snapSub.changes.pipe(
          Stream.take(remaining),
          Stream.runCollect,
          Effect.timeout(Duration.seconds(5)),
        );
        received.push(...more);
      }

      NodeAssert.equal(received.length, 2);
      NodeAssert.equal(received[0].sequence, 1);
      NodeAssert.equal(received[1].sequence, 2);
      NodeAssert.equal(received[1].electronProcesses.length, 2);
      NodeAssert.equal(received[1].power.locked, "false");
      NodeAssert.equal(received[1].power.idleSeconds, 12);

      const finalHealth = yield* receiver.health;
      NodeAssert.equal(finalHealth.status, "healthy");
      NodeAssert.equal(Option.isNone(finalHealth.lastError), true);
      NodeAssert.equal(Option.isSome(finalHealth.lastSampleAt), true);

      process.stdout.write(JSON.stringify({
        status: finalHealth.status,
        sequences: received.map((s) => s.sequence),
        electronProcesses: received[1].electronProcesses.length,
      }) + "\\n");
    }).pipe(Effect.provide(layerReceiver));
  }).pipe(Effect.provide(NodeServices.layer)),
);

await Effect.runPromise(program);
`;

        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, ["--input-type=module", "--eval", childScript], {
            cwd: path.resolve(import.meta.dirname, "../.."),
            env: { NODE_OPTIONS: "" },
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            additionalFds: {
              fd3: { type: "input", stream: Stream.empty },
              fd4: { type: "input", stream: Stream.fromQueue(fd4Outbox) },
              fd5: { type: "output" },
            },
          }),
        );

        const stderrFiber = yield* child.stderr.pipe(
          Stream.decodeText(),
          Stream.mkString,
          Effect.forkScoped,
        );
        const controlQueue = yield* Queue.unbounded<DesktopTelemetryControlMessage>();
        const controlFiber = yield* child.getOutputFd(5).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => line.trim().length > 0),
          Stream.mapEffect((line) => decodeControl(line)),
          Stream.runForEach((msg) => Queue.offer(controlQueue, msg).pipe(Effect.asVoid)),
          Effect.forkScoped,
        );

        const sendFd4 = (message: DesktopHostTelemetryMessage) =>
          encodeTelemetry(message).pipe(
            Effect.flatMap((encoded) => Queue.offer(fd4Outbox, encoder.encode(`${encoded}\n`))),
            Effect.asVoid,
          );

        const waitForControlType = <T extends DesktopTelemetryControlMessage["type"]>(type: T) =>
          Effect.gen(function* () {
            while (true) {
              const next = yield* Queue.take(controlQueue).pipe(
                Effect.timeoutOption(Duration.seconds(8)),
              );
              if (Option.isNone(next)) {
                const stderr = yield* Fiber.await(stderrFiber).pipe(
                  Effect.timeoutOption(Duration.millis(500)),
                );
                return yield* Effect.die(
                  `Timed out waiting for control message '${type}'. child stderr=${JSON.stringify(stderr)}`,
                );
              }
              if (next.value.type === type) {
                return next.value as Extract<DesktopTelemetryControlMessage, { readonly type: T }>;
              }
            }
          });

        // Wait for child's initial host-power intervals + serverReady over fd 5.
        yield* waitForControlType("serverReady");

        // Send desktopTelemetryHello over fd 4.
        yield* sendFd4({
          version: 1,
          type: "desktopTelemetryHello",
          electronPid: process.pid,
        });

        // Wait for child to verify healthy state and send setDiagnosticsDemand(true) over fd 5.
        const demand = yield* waitForControlType("setDiagnosticsDemand");
        expect(demand.enabled).toBe(true);

        const makeSnapshot = (
          sequence: number,
          idleSeconds: number,
        ): DesktopHostTelemetryMessage => {
          // @effect-diagnostics-next-line globalDate:off - test fixture builds a plain snapshot message outside the Effect clock.
          const sampledAtUnixMs = Date.now();
          return {
            version: 1,
            type: "desktopTelemetry",
            sequence,
            sampledAtUnixMs,
            electronPid: process.pid,
            power: {
              source: "electron-main",
              idle: "false",
              idleSeconds,
              locked: "false",
              suspended: false,
              onBattery: "false",
              lowPowerMode: "unknown",
              thermalState: "unknown",
              stale: false,
              updatedAt: DateTime.makeUnsafe(sampledAtUnixMs),
            },
            speedLimitPercent: Option.none(),
            electronProcesses: [
              {
                pid: process.pid,
                creationTimeMs: 1_000,
                type: "Browser",
                name: "Prismux",
                cpuPercent: 1.5,
                idleWakeupsPerSecond: 4,
                workingSetBytes: 64 * 1024 * 1024,
                peakWorkingSetBytes: 96 * 1024 * 1024,
              },
              {
                pid: process.pid + 1,
                creationTimeMs: 1_200,
                type: "GPU",
                name: "GPU Process",
                cpuPercent: 0.8,
                idleWakeupsPerSecond: 2,
                workingSetBytes: 32 * 1024 * 1024,
                peakWorkingSetBytes: 48 * 1024 * 1024,
              },
            ],
          };
        };

        // Send 2 snapshots separated by a brief pause to confirm the Windows pipe stays open.
        yield* sendFd4(makeSnapshot(1, 5));
        yield* Effect.sleep(Duration.millis(120));
        yield* sendFd4(makeSnapshot(2, 12));

        const result = yield* Effect.all(
          {
            stdout: child.stdout.pipe(Stream.decodeText(), Stream.mkString),
            stderr: Fiber.join(stderrFiber),
            exitCode: child.exitCode.pipe(Effect.map(Number)),
          },
          { concurrency: "unbounded" },
        );
        yield* Queue.end(fd4Outbox);
        yield* Fiber.await(controlFiber);

        expect(result.exitCode, result.stderr).toBe(0);
        const parsed = JSON.parse(result.stdout.trim()) as {
          readonly status: string;
          readonly sequences: readonly number[];
          readonly electronProcesses: number;
        };
        expect(parsed).toEqual({
          status: "healthy",
          sequences: [1, 2],
          electronProcesses: 2,
        });
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
