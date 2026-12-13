import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { SqliteMemoryStore } from "@prismux/memory-core";
import { DEFAULT_CHIEF_SECRETARY_NAME } from "@prismux/protocol";
import {
  applyExplicitEnvOverrides,
  formatProviderDisplay,
  isSupportedHeadlessChiefProvider,
  resolveDshHomeDirForHeadless,
  resolveHeadlessChiefInvocation,
  runHeadlessAcpSingleTurn,
  runSafeCliCapture,
} from "../chief/ChiefHeadlessRunner.js";
import {
  CHIEF_IDENTITY_HEADER_BEGIN,
  CHIEF_IDENTITY_HEADER_END,
  ChiefThreadManager,
} from "../chief/ChiefThreadManager.js";
import { isTransientPipeError } from "../cli.js";
import type { CoreChiefBridgeClient } from "../chief/CoreChiefBridgeClient.js";
import { HandoffEngine } from "../handoff/HandoffEngine.js";
import { PersistentPtyPool } from "../pty/PersistentPtyPool.js";
import { DaemonBusinessService } from "../server/DaemonBusinessRoutes.js";
import { DaemonRpcServer } from "../server/DaemonRpcServer.js";
import { PairingManager } from "../server/PairingManager.js";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("Chief custom identity, independent AGENTS.md, HTTP memory routes & headless runner", () => {
  it("syncs delegation maxConcurrentSubagents to the core bridge on policy update", async () => {
    const dataDir = createTempDir("prismux-chief-policy-sync-");
    const manager = new ChiefThreadManager({ dataDir, defaultProvider: "claude-code" });
    await manager.init();

    const configureRequests: Array<Record<string, unknown>> = [];
    manager.setCoreBridge({
      isConfigured: () => true,
      configure: async (request: Record<string, unknown>) => {
        configureRequests.push(request);
        return { ok: true, projectId: "proj-1", threadId: "th-1" };
      },
    } as unknown as CoreChiefBridgeClient);

    manager.updateUnifiedPolicy({ delegation: { maxConcurrentSubagents: 2 } });
    for (let i = 0; i < 50 && configureRequests.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(
      configureRequests.some((request) => request["maxConcurrentSubagents"] === 2),
      `expected a configure sync carrying maxConcurrentSubagents=2, got ${JSON.stringify(configureRequests)}`,
    );
  });

  it("auto-generates chief/AGENTS.md, preserves user prose across renames & engine switches, and builds ChiefSystemContext", async () => {
    const dataDir = createTempDir("prismux-chief-identity-");
    const manager = new ChiefThreadManager({ dataDir, defaultProvider: "claude-code" });
    const initial = await manager.init();

    assert.equal(initial.secretaryName, DEFAULT_CHIEF_SECRETARY_NAME);
    assert.equal(initial.agentsMdPath, join(dataDir, "chief", "AGENTS.md"));
    assert.equal(existsSync(initial.agentsMdPath), true);

    const initialMd = manager.getAgentsMd();
    assert.ok(initialMd.content.includes(CHIEF_IDENTITY_HEADER_BEGIN));
    assert.ok(initialMd.content.includes(CHIEF_IDENTITY_HEADER_END));
    assert.ok(initialMd.content.includes(DEFAULT_CHIEF_SECRETARY_NAME));
    assert.ok(initialMd.content.includes("Codex / Claude / Antigravity / Gemini"));
    assert.equal(initialMd.content.includes("Claude Code"), false);

    const customBodyMarker = "## 我的专属工作纪律\n- 每次部署前必须跑完回归测试并汇报摘要。\n";
    manager.saveAgentsMd({
      content: `${initialMd.content.trimEnd()}\n\n${customBodyMarker}`,
    });

    const renamed = manager.updateProfile({ secretaryName: "猫猫" });
    assert.equal(renamed.secretaryName, "猫猫");
    assert.equal(renamed.activeProvider, "claude-code");

    const afterRenameMd = readFileSync(initial.agentsMdPath, "utf8");
    assert.ok(afterRenameMd.includes("猫猫"));
    assert.ok(afterRenameMd.includes("@猫猫"));
    assert.ok(afterRenameMd.includes(customBodyMarker));

    const switched1 = await manager.switchProvider("codex", "gpt-5.4", "high");
    assert.equal(switched1.secretaryName, "猫猫");
    assert.equal(switched1.agentsMdPath, initial.agentsMdPath);

    const switched2 = await manager.switchProvider("antigravity", "gemini-3-pro");
    assert.equal(switched2.secretaryName, "猫猫");

    const switched3 = await manager.switchProvider("gemini");
    assert.equal(switched3.secretaryName, "猫猫");
    assert.equal(readFileSync(initial.agentsMdPath, "utf8"), afterRenameMd);

    const reloadedManager = new ChiefThreadManager({ dataDir });
    const reloadedSlot = await reloadedManager.init();
    assert.equal(reloadedSlot.secretaryName, "猫猫");
    assert.equal(reloadedSlot.activeProvider, "gemini");
    assert.equal(reloadedSlot.agentsMdPath, initial.agentsMdPath);

    const ctx = reloadedManager.buildChiefSystemContext();
    assert.equal(ctx.secretaryName, "猫猫");
    assert.equal(ctx.agentsMdPath, initial.agentsMdPath);
    assert.ok(ctx.systemPrompt.includes("猫猫"));
    assert.ok(ctx.systemPrompt.includes("@猫猫"));
    assert.ok(ctx.systemPrompt.includes(customBodyMarker.trim()));

    const resetRes = reloadedManager.saveAgentsMd({ reset: true });
    assert.equal(resetRes.ok, true);
    assert.ok(resetRes.content.includes("猫猫"));
    assert.equal(resetRes.content.includes("我的专属工作纪律"), false);
  });

  it("formats Chief headless provider labels consistently with agent settings (Claude / DSH / Pi / custom ACP)", () => {
    assert.equal(formatProviderDisplay("claude-code"), "Claude");
    assert.equal(formatProviderDisplay("codex"), "Codex");
    assert.equal(formatProviderDisplay("dsh"), "DSH");
    assert.equal(formatProviderDisplay("pi"), "Pi");
    assert.equal(formatProviderDisplay("glm-acp-agent"), "glm-acp-agent");
    assert.equal(formatProviderDisplay("qwen-code"), "qwen-code");
  });

  it("exposes /v1/chief/profile, /v1/chief/agents-md, and /v1/memory/{upsert,stats,search,entries,delete} over authenticated HTTP", async () => {
    const dataDir = createTempDir("prismux-daemon-routes-");
    const chiefManager = new ChiefThreadManager({ dataDir, defaultProvider: "claude-code" });
    await chiefManager.init();
    const handoffEngine = new HandoffEngine();
    const ptyPool = new PersistentPtyPool();
    const memoryStore = new SqliteMemoryStore({
      dbPath: join(dataDir, "memory.db"),
      machineId: "daemon-test-machine",
      embeddingDimensions: 8,
      enableWal: true,
    });
    await memoryStore.initialize();

    const businessService = new DaemonBusinessService({
      dataDir,
      hostVersion: "0.4.4-rc.1",
      machineId: "daemon-test-machine",
      chiefManager,
      handoffEngine,
      memoryStore,
      memoryDbPath: join(dataDir, "memory.db"),
    });

    const token = "test-daemon-bearer-token";
    const qqGroupToken = "test-qq-group-bearer-token";
    const pairingManager = new PairingManager({ initialAuthToken: token });
    pairingManager.registerScopedToken(qqGroupToken, "qq_group:123456", "qq-group-test");

    const server = new DaemonRpcServer({
      port: 0,
      headless: true,
      pairingManager,
      ptyPool,
      chiefManager,
      handoffEngine,
      memoryStore,
      businessService,
    });

    await server.start();
    const baseUrl = server.getHttpUrl();
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
    const qqGroupHeaders = {
      Authorization: `Bearer ${qqGroupToken}`,
      "Content-Type": "application/json",
    };

    try {
      // 1. Update Chief name via PUT /v1/chief/profile
      const profileRes = await fetch(`${baseUrl}/v1/chief/profile`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ secretaryName: "小棱" }),
      });
      assert.equal(profileRes.status, 200);
      const profileJson = (await profileRes.json()) as {
        ok: boolean;
        secretaryName: string;
        slot: { secretaryName: string; agentsMdPath: string };
      };
      assert.equal(profileJson.ok, true);
      assert.equal(profileJson.secretaryName, "小棱");
      assert.equal(profileJson.slot.secretaryName, "小棱");
      assert.ok(profileJson.slot.agentsMdPath.endsWith(join("chief", "AGENTS.md")));

      // 2. Read & Save /v1/chief/agents-md
      const mdGetRes = await fetch(`${baseUrl}/v1/chief/agents-md`, { headers });
      assert.equal(mdGetRes.status, 200);
      const mdGetJson = (await mdGetRes.json()) as { ok: boolean; content: string; path: string };
      assert.equal(mdGetJson.ok, true);
      assert.ok(mdGetJson.content.includes("小棱"));

      const customMd = `${mdGetJson.content}\n## 用户自定义规则\n- 保持极简风格。\n`;
      const mdPutRes = await fetch(`${baseUrl}/v1/chief/agents-md`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ content: customMd }),
      });
      assert.equal(mdPutRes.status, 200);
      const mdPutJson = (await mdPutRes.json()) as { ok: boolean; content: string };
      assert.equal(mdPutJson.content, customMd);

      // 3. Switch provider via POST /v1/chief/switch -> secretaryName & AGENTS.md persist untouched
      const switchRes = await fetch(`${baseUrl}/v1/chief/switch`, {
        method: "POST",
        headers,
        body: JSON.stringify({ provider: "codex", model: "gpt-5.4", dialMode: "oracle" }),
      });
      assert.equal(switchRes.status, 200);
      const switchJson = (await switchRes.json()) as {
        ok: boolean;
        slot: { activeProvider: string; secretaryName: string };
      };
      assert.equal(switchJson.slot.activeProvider, "codex");
      assert.equal(switchJson.slot.secretaryName, "小棱");

      const mdAfterSwitchRes = await fetch(`${baseUrl}/v1/chief/agents-md`, { headers });
      const mdAfterSwitchJson = (await mdAfterSwitchRes.json()) as { content: string };
      assert.equal(mdAfterSwitchJson.content, customMd);

      // 4. Upsert memory with structured tags via POST /v1/memory/upsert
      const upsertRes = await fetch(`${baseUrl}/v1/memory/upsert`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          namespace: "private/chief",
          kind: "preference",
          title: "Monorepo 包管理偏好",
          content: "统一使用 pnpm 管理 Monorepo 依赖，避免混用 npm install 造成锁文件污染。",
          tags: ["pnpm", "monorepo"],
          sourceRef: "manual-ui",
        }),
      });
      assert.equal(upsertRes.status, 200);
      const upserted = (await upsertRes.json()) as {
        id: string;
        entry: { id: string; tags?: string[] };
      };
      assert.deepEqual(upserted.entry.tags, ["pnpm", "monorepo"]);

      // 5. Verify GET /v1/memory/stats reports dbSizeBytes (> 0) and POST /v1/memory/search honors singular `namespace`
      const statsRes = await fetch(`${baseUrl}/v1/memory/stats`, { headers });
      assert.equal(statsRes.status, 200);
      const statsJson = (await statsRes.json()) as {
        ok: boolean;
        totalEntries: number;
        dbSizeBytes?: number;
      };
      assert.equal(statsJson.ok, true);
      assert.equal(statsJson.totalEntries, 1);
      assert.ok(
        (statsJson.dbSizeBytes ?? 0) > 0,
        "memory stats should report real dbSizeBytes > 0",
      );

      const searchMatchRes = await fetch(`${baseUrl}/v1/memory/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "Monorepo", namespace: "private/chief", limit: 10 }),
      });
      assert.equal(searchMatchRes.status, 200);
      const searchMatchJson = (await searchMatchRes.json()) as {
        hits: Array<{ entry: { title: string; namespace: string; tags?: string[] } }>;
      };
      assert.equal(searchMatchJson.hits.length, 1);
      assert.equal(searchMatchJson.hits[0]?.entry.namespace, "private/chief");
      assert.deepEqual(searchMatchJson.hits[0]?.entry.tags, ["pnpm", "monorepo"]);

      const searchMismatchRes = await fetch(`${baseUrl}/v1/memory/search`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "Monorepo", namespace: "workspace/other-repo", limit: 10 }),
      });
      assert.equal(searchMismatchRes.status, 200);
      const searchMismatchJson = (await searchMismatchRes.json()) as {
        hits: Array<{ entry: { title: string } }>;
      };
      assert.equal(searchMismatchJson.hits.length, 0);

      // 6. Verify qq_group caller is physically blocked from chief routes
      const forbiddenRes = await fetch(`${baseUrl}/v1/chief/agents-md`, {
        headers: qqGroupHeaders,
      });
      assert.equal(forbiddenRes.status, 403);

      // 7. Verify authenticated soft-delete HTTP routes (`DELETE /v1/memory/entries/:id` & `POST /v1/memory/delete`)
      const targetId = upserted.id;
      const forbiddenDeleteRes = await fetch(
        `${baseUrl}/v1/memory/entries/${encodeURIComponent(targetId)}`,
        {
          method: "DELETE",
          headers: qqGroupHeaders,
        },
      );
      assert.equal(forbiddenDeleteRes.status, 403);

      const forbiddenPostDeleteRes = await fetch(`${baseUrl}/v1/memory/delete`, {
        method: "POST",
        headers: qqGroupHeaders,
        body: JSON.stringify({ id: targetId }),
      });
      assert.equal(forbiddenPostDeleteRes.status, 403);

      const badDeleteRes = await fetch(`${baseUrl}/v1/memory/delete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ id: "   " }),
      });
      assert.equal(badDeleteRes.status, 400);

      const deleteRes = await fetch(
        `${baseUrl}/v1/memory/entries/${encodeURIComponent(targetId)}`,
        {
          method: "DELETE",
          headers,
        },
      );
      assert.equal(deleteRes.status, 200);
      const deleteJson = (await deleteRes.json()) as {
        ok: boolean;
        id: string;
        deleted: boolean;
        deletedAt: number;
      };
      assert.equal(deleteJson.ok, true);
      assert.equal(deleteJson.id, targetId);
      assert.equal(deleteJson.deleted, true);
      assert.ok(deleteJson.deletedAt > 0);

      const deleteAgainRes = await fetch(
        `${baseUrl}/v1/memory/entries/${encodeURIComponent(targetId)}`,
        {
          method: "DELETE",
          headers,
        },
      );
      assert.equal(deleteAgainRes.status, 404);

      const statsAfterDeleteRes = await fetch(`${baseUrl}/v1/memory/stats`, { headers });
      const statsAfterDeleteJson = (await statsAfterDeleteRes.json()) as { totalEntries: number };
      assert.equal(statsAfterDeleteJson.totalEntries, 0);

      const secondEntry = await memoryStore.upsert({
        namespace: "private/chief",
        kind: "fact",
        title: "待软删测试条目",
        content: "验证 POST /v1/memory/delete 路由生效",
        machineId: "test-machine",
      });
      const postDeleteRes = await fetch(`${baseUrl}/v1/memory/delete`, {
        method: "POST",
        headers,
        body: JSON.stringify({ id: secondEntry.id }),
      });
      assert.equal(postDeleteRes.status, 200);
      const postDeleteJson = (await postDeleteRes.json()) as {
        ok: boolean;
        id: string;
        deleted: boolean;
      };
      assert.equal(postDeleteJson.ok, true);
      assert.equal(postDeleteJson.id, secondEntry.id);
      assert.equal(postDeleteJson.deleted, true);
      assert.equal((await memoryStore.listEntries("owner_chief", { limit: 10 })).length, 0);
    } finally {
      await server.stop();
      ptyPool.dispose();
      await memoryStore.close();
    }
  });

  it("never crashes on immediate-exit child EPIPE, supports headless single-turn ACP, honors AGY guard, and enforces <8191 argv across 5 stdin CLIs", async () => {
    const dataDir = createTempDir("prismux-headless-runner-");

    // 1. EPIPE resilience
    const ac1 = new AbortController();
    const epipeOutcome = await runSafeCliCapture(
      {
        mode: "cli-stdin",
        executablePath: process.execPath,
        args: ["-e", "process.stderr.write('simulated immediate failure\\n'); process.exit(1);"],
        stdinPrompt: "x".repeat(192 * 1024),
        label: "Claude",
      },
      ac1.signal,
    );
    assert.equal(epipeOutcome.ok, false);
    assert.ok(
      typeof epipeOutcome.error === "string" && epipeOutcome.error.includes("退出码 1"),
      `Expected exit-code diagnostic, got: ${epipeOutcome.error}`,
    );

    // 2. Direct runHeadlessAcpSingleTurn with provider=antigravity & no policyApproved fails closed
    const directDenied = await runHeadlessAcpSingleTurn(
      {
        mode: "acp-single-turn",
        provider: "antigravity",
        executablePath: process.execPath,
        args: ["-e", "process.exit(0)"],
        acpPrompt: "hello",
        label: "Antigravity",
      },
      new AbortController().signal,
    );
    assert.equal(directDenied.ok, false);
    assert.ok(directDenied.error?.includes("ERR_SUBSCRIPTION_ORCHESTRATION_BLOCKED"));

    // 3. ACP initialize handshake carries honest clientInfo { name: "prismux", title: "Prismux", version }
    const captureClientInfoScript = [
      "const readline = require('node:readline');",
      "const rl = readline.createInterface({ input: process.stdin });",
      "const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
      "let seenClientInfo = null;",
      "rl.on('line', (line) => {",
      "  const msg = JSON.parse(line);",
      "  if (msg.method === 'initialize') {",
      "    seenClientInfo = msg.params?.clientInfo ?? null;",
      "    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });",
      "  } else if (msg.method === 'session/new') {",
      "    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's-ci' } });",
      "  } else if (msg.method === 'session/prompt') {",
      "    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's-ci', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(seenClientInfo) } } } });",
      "    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });",
      "  }",
      "});",
    ].join(" ");
    const ciOutcome = await runHeadlessAcpSingleTurn(
      {
        mode: "acp-single-turn",
        executablePath: process.execPath,
        args: ["-e", captureClientInfoScript],
        acpPrompt: "ping",
        label: "DSH",
      },
      new AbortController().signal,
    );
    assert.equal(ciOutcome.ok, true, ciOutcome.error);
    const parsedCi = JSON.parse(ciOutcome.output ?? "null") as {
      name?: string;
      title?: string;
      version?: string;
    };
    assert.equal(parsedCi?.name, "prismux");
    assert.equal(parsedCi?.title, "Prismux");
    assert.ok(typeof parsedCi?.version === "string" && parsedCi.version.length > 0);

    // 4. Supported providers & transient pipe error classifier
    for (const p of [
      "claude-code",
      "codex",
      "gemini",
      "opencode",
      "dsh",
      "antigravity",
      "pi",
    ] as const) {
      assert.equal(isSupportedHeadlessChiefProvider(p), true, `${p} should be supported`);
    }
    assert.equal(isSupportedHeadlessChiefProvider("cursor"), false);
    assert.equal(
      isTransientPipeError(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })),
      true,
    );
    assert.equal(isTransientPipeError(new Error("fatal syntax error")), false);

    // 5. Windows 8191-char argv ceiling across all 5 stdin CLIs with a 32 KiB prompt
    const fakeBinDir = createTempDir("prismux-fake-cli-bins-");
    const ext = process.platform === "win32" ? ".cmd" : "";
    for (const bin of ["claude", "codex", "gemini", "opencode", "pi"]) {
      const binPath = join(fakeBinDir, `${bin}${ext}`);
      writeFileSync(binPath, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", {
        mode: 0o755,
      });
    }
    const origPath = process.env["PATH"];
    process.env["PATH"] =
      `${fakeBinDir}${process.platform === "win32" ? ";" : ":"}${origPath ?? ""}`;
    try {
      const hugePrompt = "ChiefContextContent ".repeat(1_700);
      assert.ok(hugePrompt.length > 32_768);
      for (const provider of ["claude-code", "codex", "gemini", "opencode", "pi"] as const) {
        const inv = await resolveHeadlessChiefInvocation({
          provider,
          prompt: hugePrompt,
          cwd: dataDir,
        });
        assert.equal("unsupportedReason" in inv, false, `${provider} should resolve mock CLI`);
        if (!("unsupportedReason" in inv)) {
          assert.equal(inv.mode, "cli-stdin");
          assert.equal(inv.stdinPrompt, hugePrompt);
          const totalArgvLen = inv.args.join(" ").length;
          assert.ok(
            totalArgvLen < 8_191,
            `${provider} argv length ${totalArgvLen} exceeded Windows 8191 limit`,
          );
        }
      }
    } finally {
      process.env["PATH"] = origPath;
    }

    // 6. DSH locator & applyExplicitEnvOverrides
    const dshFakeHome = createTempDir("prismux-dsh-home-");
    const dshAppData = join(dshFakeHome, "AppData", "Roaming");
    const nextHomeDir = join(dshFakeHome, "custom-dsh-next");
    const stableHomeDir = join(dshFakeHome, "custom-dsh-stable");
    mkdirSync(nextHomeDir, { recursive: true });
    mkdirSync(stableHomeDir, { recursive: true });

    const nextLocFile = join(dshAppData, "DSH NEXT", "home", "desktop-next-location.json");
    mkdirSync(join(dshAppData, "DSH NEXT", "home"), { recursive: true });
    writeFileSync(nextLocFile, JSON.stringify({ home: nextHomeDir }), "utf8");
    assert.equal(
      resolveDshHomeDirForHeadless({ APPDATA: dshAppData }, dshFakeHome, "win32"),
      nextHomeDir,
    );

    rmSync(join(dshAppData, "DSH NEXT"), { recursive: true, force: true });
    const stableStateFile = join(dshAppData, "DSH Desktop", "data-directory", "state.json");
    mkdirSync(join(dshAppData, "DSH Desktop", "data-directory"), { recursive: true });
    writeFileSync(stableStateFile, JSON.stringify({ activeHome: stableHomeDir }), "utf8");
    assert.equal(
      resolveDshHomeDirForHeadless({ APPDATA: dshAppData }, dshFakeHome, "win32"),
      stableHomeDir,
    );

    const overriddenEnv = applyExplicitEnvOverrides(
      { KEEP: "1", DSH_DESKTOP_DEFAULT_PROFILE: "stale" },
      { ELECTRON_RUN_AS_NODE: "1", DSH_DESKTOP_DEFAULT_PROFILE: undefined },
    );
    assert.equal(overriddenEnv["KEEP"], "1");
    assert.equal(overriddenEnv["ELECTRON_RUN_AS_NODE"], "1");
    assert.equal("DSH_DESKTOP_DEFAULT_PROFILE" in overriddenEnv, false);
  });
});
