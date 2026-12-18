import * as NodeHttp2 from "node:http2";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  decodeEmulatorClipData,
  encodeEmulatorClipData,
  findAndroidEmulatorGrpcEndpoint,
  getAndroidEmulatorClipboardViaGrpc,
  isAndroidShellClipboardUnsupported,
  parseAndroidEmulatorConsolePort,
  parseAndroidShellClipboardText,
  setAndroidEmulatorClipboardViaGrpc,
} from "./AndroidClipboard.ts";

describe("AndroidClipboard", () => {
  const servers: NodeHttp2.Http2Server[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop()!;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("encodes and decodes ClipData protobuf payloads including CJK and empty strings", () => {
    expect(decodeEmulatorClipData(encodeEmulatorClipData(""))).toBe("");
    expect(decodeEmulatorClipData(encodeEmulatorClipData("hello-clipboard"))).toBe(
      "hello-clipboard",
    );
    const unicode = "猫猫剪贴板测试 🐱 Prismux v1.0.4\n第二行";
    expect(decodeEmulatorClipData(encodeEmulatorClipData(unicode))).toBe(unicode);
  });

  it("parses emulator serials and discovers grpc port & token from pid ini files", () => {
    expect(parseAndroidEmulatorConsolePort("emulator-5554")).toBe("5554");
    expect(parseAndroidEmulatorConsolePort("emulator-5556")).toBe("5556");
    expect(parseAndroidEmulatorConsolePort("R58M123456A")).toBeNull();

    const found = findAndroidEmulatorGrpcEndpoint("emulator-5554", {
      discoveryDirs: () => ["/fake/avd/running"],
      readDirectory: () => ["pid_1001.ini", "pid_1002.ini", "ignored.txt"],
      processIsAlive: (name) => name === "pid_1002.ini",
      readText: () => "port.serial=5554\ngrpc.port=8554\ngrpc.token=secret-tok\n",
      modifiedMs: () => 12345,
    });
    expect(found).toEqual({ port: 8554, token: "secret-tok" });
  });

  it("roundtrips setClipboard and getClipboard over live HTTP/2 gRPC with bearer auth", async () => {
    let storedClip = "";
    let seenAuth = "";

    const server = NodeHttp2.createServer();
    servers.push(server);
    server.on("stream", (stream, headers) => {
      const path = String(headers[":path"] ?? "");
      seenAuth = String(headers.authorization ?? "");
      const bodyChunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => bodyChunks.push(chunk));
      stream.on("end", () => {
        const raw = Buffer.concat(bodyChunks);
        const msgLen = raw.length >= 5 ? raw.readUInt32BE(1) : 0;
        const payload = raw.subarray(5, 5 + msgLen);

        if (path.endsWith("/setClipboard")) {
          storedClip = decodeEmulatorClipData(payload);
          stream.respond(
            { ":status": 200, "content-type": "application/grpc" },
            { waitForTrailers: true },
          );
          stream.on("wantTrailers", () => {
            stream.sendTrailers({ "grpc-status": "0" });
          });
          const emptyFrame = Buffer.alloc(5);
          stream.end(emptyFrame);
          return;
        }

        if (path.endsWith("/getClipboard")) {
          const encoded = encodeEmulatorClipData(storedClip);
          const frame = Buffer.alloc(5 + encoded.length);
          frame[0] = 0;
          frame.writeUInt32BE(encoded.length, 1);
          encoded.copy(frame, 5);
          stream.respond(
            { ":status": 200, "content-type": "application/grpc" },
            { waitForTrailers: true },
          );
          stream.on("wantTrailers", () => {
            stream.sendTrailers({ "grpc-status": "0" });
          });
          stream.end(frame);
          return;
        }

        stream.respond({ ":status": 200, "content-type": "application/grpc", "grpc-status": "12" });
        stream.end();
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected numeric loopback address");
    }
    const endpoint = { port: address.port, token: "emu-token-42" };

    const sample = "Prismux Android 15 剪贴板同步 OK ✓";
    await setAndroidEmulatorClipboardViaGrpc(endpoint, sample);
    expect(seenAuth).toBe("Bearer emu-token-42");

    const readBack = await getAndroidEmulatorClipboardViaGrpc(endpoint);
    expect(readBack).toBe(sample);
  });

  it("classifies Android shell clipboard unsupported responses and parses cmd clipboard output", () => {
    expect(isAndroidShellClipboardUnsupported("", "No shell command implementation.\n")).toBe(true);
    expect(isAndroidShellClipboardUnsupported("Unknown command: get", "")).toBe(true);
    expect(isAndroidShellClipboardUnsupported("Clipboard text: hello", "")).toBe(false);

    expect(parseAndroidShellClipboardText("Clipboard text: hello world\n")).toBe("hello world");
    expect(parseAndroidShellClipboardText("null\n")).toBe("");
    expect(parseAndroidShellClipboardText("plain line\r\n")).toBe("plain line");
  });
});
