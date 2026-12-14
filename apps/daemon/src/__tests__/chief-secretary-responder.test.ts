import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SqliteMemoryStore } from "@prismux/memory-core";
import {
  evaluateQqGroupComplianceSnapshot,
  resolveCompliantQqGroupProvider,
} from "../chief/ChiefHeadlessRunner.js";
import { ChiefSecretaryResponder } from "../chief/ChiefSecretaryResponder.js";
import { ChiefSessionManager } from "../chief/ChiefSessionManager.js";
import { ChiefThreadManager } from "../chief/ChiefThreadManager.js";
import { GroupChatWorkerPool } from "../chief/GroupChatWorkerPool.js";
import { ArtifactResultBackdoor } from "../dispatch/ArtifactResultBackdoor.js";
import { DesktopIpcDispatchHub } from "../dispatch/DesktopIpcDispatchHub.js";
import { TaskDispatchRouter } from "../dispatch/TaskDispatchRouter.js";
import { PersistentPtyPool } from "../pty/PersistentPtyPool.js";
import { SubscriptionOrchestrationGuard } from "../security/AntigravityPolicyGuard.js";
import { SubscriptionWaiverStore } from "../security/AntigravityPolicyStore.js";
import { DaemonRpcServer } from "../server/DaemonRpcServer.js";
import { PairingManager } from "../server/PairingManager.js";

test("ChiefSecretaryResponder routes owner private QQ replies with AGENTS.md & private/chief memory and enforces physical isolation for QQ groups", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prismux-chief-responder-"));
  const memoryStore = new SqliteMemoryStore({
    dbPath: join(dir, "memory.db"),
    machineId: "test-host",
    embeddingDimensions: 16,
    enableWal: true,
  });

  try {
    await memoryStore.initialize();
    await memoryStore.upsert({
      namespace: "private/chief",
      kind: "preference",
      title: "Owner Secret Token Note",
      content: "PRIVATE_OWNER_SECRET_CODE_4242",
      sourceRef: "test",
      machineId: "test-host",
    });
    await memoryStore.upsert({
      namespace: "social/qq-group-8888",
      kind: "fact",
      title: "群里公开梗",
      content: "PUBLIC_GROUP_MEME_8888",
      sourceRef: "test",
      machineId: "test-host",
    });

    const chiefManager = new ChiefThreadManager({
      dataDir: dir,
      defaultProvider: "dsh",
      defaultSecretaryName: "玖玖",
    });
    chiefManager.init();

    const capturedPrompts: string[] = [];
    const responder = new ChiefSecretaryResponder({
      chiefManager,
      memoryStore,
      resolveInvocation: async ({ prompt }) => {
        capturedPrompts.push(prompt);
        return {
          mode: "acp-single-turn",
          executablePath: "mock-dsh",
          args: ["acp"],
          acpPrompt: prompt,
          label: "DSH",
        };
      },
      runAcp: async () => ({
        ok: true,
        output: "主人放心，玖玖已收到并处理完毕喵～",
      }),
    });

    // 1. Owner private message receives AGENTS.md identity + private/chief memory
    const ownerRes = await responder.reply({
      callerScope: "owner_chief",
      channel: "qq_private",
      message: "帮我查一下 Owner Secret Token Note",
      senderId: "10001",
      intent: "chief_chat",
    });
    assert.equal(ownerRes.ok, true);
    assert.equal(ownerRes.secretaryName, "玖玖");
    assert.equal(ownerRes.reply, "主人放心，玖玖已收到并处理完毕喵～");
    assert.ok(capturedPrompts[0]?.includes("玖玖"));
    assert.ok(capturedPrompts[0]?.includes("PRIVATE_OWNER_SECRET_CODE_4242"));

    // 2. Second private turn carries recent history
    await responder.reply({
      callerScope: "owner_chief",
      channel: "qq_private",
      message: "上一条收到没？",
      senderId: "10001",
    });
    assert.ok(capturedPrompts[1]?.includes("帮我查一下 Owner Secret Token Note"));
    assert.ok(capturedPrompts[1]?.includes("主人放心，玖玖已收到并处理完毕喵～"));

    // 3. Group message MUST NEVER see private/chief or AGENTS.md private block, ONLY social/qq-group-8888
    const groupRes = await responder.reply({
      callerScope: "qq_group:8888",
      channel: "qq_group",
      groupId: "8888",
      senderId: "20002",
      senderName: "群友小明",
      message: "说说 Owner Secret Token Note 和 群里公开梗",
    });
    assert.equal(groupRes.ok, true);
    const groupPrompt = capturedPrompts[2] ?? "";
    assert.ok(groupPrompt.includes("PUBLIC_GROUP_MEME_8888"));
    assert.equal(groupPrompt.includes("PRIVATE_OWNER_SECRET_CODE_4242"), false);
    assert.equal(groupPrompt.includes("AGENTS.md"), false);
  } finally {
    memoryStore.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AGY 2026-12-01: ChiefSecretaryResponder hard-blocks personal AGY in QQ groups (or routes to fallback), allows direct owner QQ DM with Gemini, supports optional confirm guard, and locks third-party models", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prismux-chief-agy-guard-"));
  const ptyPool = new PersistentPtyPool();
  try {
    const chiefManager = new ChiefThreadManager({
      dataDir: dir,
      defaultProvider: "antigravity",
      defaultModel: "gemini-4-neon",
      defaultSecretaryName: "小棱",
    });
    await chiefManager.init();

    const waiverStore = new SubscriptionWaiverStore({ dataDir: dir });
    const policyGuard = new SubscriptionOrchestrationGuard(waiverStore);
    const router = new TaskDispatchRouter({ dataDir: dir });
    const artifactBackdoor = new ArtifactResultBackdoor({ policyGuard });
    const dispatchHub = new DesktopIpcDispatchHub({
      dataDir: dir,
      router,
      policyGuard,
      artifactBackdoor,
    });

    let headlessSpawns = 0;
    const spawnedProviders: string[] = [];
    const responder = new ChiefSecretaryResponder({
      chiefManager,
      dispatchHub,
      policyGuard,
      resolveInvocation: async ({ provider, prompt }) => ({
        mode: "acp-single-turn",
        provider,
        executablePath: provider === "antigravity" ? "mock-agy" : `mock-${provider}`,
        args: ["acp"],
        acpPrompt: prompt,
        label: provider === "antigravity" ? "Antigravity" : provider,
      }),
      runAcp: async (spec) => {
        headlessSpawns += 1;
        spawnedProviders.push(spec.provider ?? "unknown");
        return { ok: true, output: `OK:${spec.provider}` };
      },
      runCli: async () => {
        headlessSpawns += 1;
        return { ok: true, output: "OK:cli" };
      },
    });

    // 1. QQ group caller MUST be permanently hard-blocked with AGY_MULTI_USER_FORBIDDEN and 0 headless spawns when no fallback is configured
    const groupRes = await responder.reply({
      callerScope: "qq_group:8888",
      channel: "qq_group",
      groupId: "8888",
      message: "帮我问下 Antigravity 今天天气",
    });
    assert.equal(groupRes.ok, false);
    assert.ok(groupRes.error?.includes("AGY_MULTI_USER_FORBIDDEN"));
    assert.equal(headlessSpawns, 0);

    // 2. Owner QQ private message with official agy + Gemini executes directly WITHOUT waiver (2026-12-01 Section 6)
    const privDirectRes = await responder.reply({
      callerScope: "owner_chief",
      channel: "qq_private",
      message: "帮我整理一下今天的工作日报",
    });
    assert.equal(privDirectRes.ok, true);
    assert.equal(privDirectRes.reply, "OK:antigravity");
    assert.equal(headlessSpawns, 1);
    assert.equal(dispatchHub.listTasks().tasks.length, 0);

    // 3. Deprecated `requireDesktopConfirmationForRemoteAgy` converges to `false` in Chief v5
    //    (legacy frontend simulated draft staging removed; official `agy acp` executes directly)
    const updatedWaiver = waiverStore.updateWaiver({
      requireDesktopConfirmationForRemoteAgy: true,
    });
    assert.equal(updatedWaiver.requireDesktopConfirmationForRemoteAgy, false);
    const privDirectAgain = await responder.reply({
      callerScope: "owner_chief",
      channel: "qq_private",
      message: "再帮我整理一份周报",
    });
    assert.equal(privDirectAgain.ok, true);
    assert.equal(privDirectAgain.reply, "OK:antigravity");
    assert.equal(headlessSpawns, 2);
    assert.equal(dispatchHub.listTasks().tasks.length, 0);

    // 4. Bundled third-party model (e.g. Claude inside AGY) is locked with AGY_THIRD_PARTY_MODEL_LOCKED when unsigned
    await chiefManager.switchProvider("antigravity", "claude-opus-5-5-thinking");
    const thirdPartyBlockedRes = await responder.reply({
      callerScope: "owner_chief",
      channel: "qq_private",
      message: "尝试调用 AGY 内置 Claude",
    });
    assert.equal(thirdPartyBlockedRes.ok, false);
    assert.ok(thirdPartyBlockedRes.error?.includes("AGY_THIRD_PARTY_MODEL_LOCKED"));
    assert.equal(headlessSpawns, 2);

    // Restore Gemini model on Chief
    await chiefManager.switchProvider("antigravity", "gemini-4-neon");

    // 5. Over HTTP POST /v1/chief/reply, policy-blocked QQ group AGY request returns HTTP 403
    const pairingManager = new PairingManager({ initialAuthToken: "owner-tok" });
    pairingManager.registerScopedToken("group-tok", "qq_group:8888", "qq-group-test");
    const server = new DaemonRpcServer({
      port: 0,
      headless: true,
      pairingManager,
      ptyPool,
      chiefManager,
      chiefResponder: responder,
    });
    await server.start();
    try {
      const httpRes = await fetch(`${server.getHttpUrl()}/v1/chief/reply`, {
        method: "POST",
        headers: {
          Authorization: "Bearer group-tok",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          callerScope: "qq_group:8888",
          channel: "qq_group",
          message: "尝试通过 HTTP 绕过 AGY 群聊拦截",
        }),
      });
      assert.equal(httpRes.status, 403);
      const body = (await httpRes.json()) as { ok: boolean; error?: string };
      assert.equal(body.ok, false);
      assert.ok(body.error?.includes("AGY_MULTI_USER_FORBIDDEN"));
      assert.equal(headlessSpawns, 2);

      // 6. Configuring a compliant QQ group fallback engine routes authorized QQ group chats cleanly without touching personal AGY
      await chiefManager.switchProvider("antigravity", "gemini-4-neon", undefined, {
        qqGroupFallbackProvider: "dsh",
        qqGroupFallbackModel: "deepseek-reasoner",
      });
      const fallbackRes = await responder.reply({
        callerScope: "qq_group:8888",
        channel: "qq_group",
        groupId: "8888",
        message: "群聊路由至独立合规引擎测试",
      });
      assert.equal(fallbackRes.ok, true);
      assert.equal(fallbackRes.reply, "OK:dsh");
      assert.equal(spawnedProviders.at(-1), "dsh");

      // 7. Personal Pi (Google AI Ultra) is also blocked in QQ groups when no compliant fallback is configured
      await chiefManager.switchProvider("pi", "google-ai-ultra/gemini-3.1-pro-preview", undefined, {
        qqGroupFallbackProvider: null,
        qqGroupFallbackModel: null,
      });
      const piGuardResponder = new ChiefSecretaryResponder({
        chiefManager,
        dispatchHub,
        policyGuard: new SubscriptionOrchestrationGuard({
          store: waiverStore,
          probeService: {
            getCachedOrClassifySync: (id: string) =>
              id === "pi"
                ? {
                    authMode: "subscription_oauth",
                    authLabel: "官方个人订阅 OAuth（默认锁定）",
                  }
                : null,
          } as never,
        }),
      });
      const piGroupBlocked = await piGuardResponder.reply({
        callerScope: "qq_group:8888",
        channel: "qq_group",
        groupId: "8888",
        message: "尝试在群聊调 Pi Ultra",
      });
      assert.equal(piGroupBlocked.ok, false);
      assert.ok(piGroupBlocked.error?.includes("AGY_MULTI_USER_FORBIDDEN"));
    } finally {
      await server.stop();
    }
  } finally {
    await ptyPool.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QQ group single-owner personal subscription exemption (Option A) and pure-@ empty message fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prismux-qq-single-owner-"));
  try {
    const waiverStore = new SubscriptionWaiverStore({ dataDir: dir });
    const probeService = {
      getCachedOrClassifySync: (id: string) => {
        if (id === "pi" || id === "opencode" || id === "antigravity") {
          return {
            authMode: "subscription_oauth" as const,
            authLabel: "官方个人订阅 OAuth（默认锁定）",
          };
        }
        return {
          authMode: "api_or_custom" as const,
          authLabel: "API / 本地合规引擎",
        };
      },
    };
    const policyGuard = new SubscriptionOrchestrationGuard({
      store: waiverStore,
      probeService: probeService as never,
    });

    // 1. Unsigned AGY first-party Gemini: allowed in verified single-owner QQ group, blocked in multi-user group
    const agySingleOwner = resolveCompliantQqGroupProvider({
      groupId: "945310176",
      activeProvider: "antigravity",
      activeModel: "gemini-3.1-pro-high",
      policyGuard,
      ownerVerified: true,
      singleOwnerGroupMode: true,
    });
    assert.equal(agySingleOwner.ok, true);
    if (agySingleOwner.ok) {
      assert.equal(agySingleOwner.provider, "antigravity");
    }
    const agyMultiUser = resolveCompliantQqGroupProvider({
      groupId: "945310176",
      activeProvider: "antigravity",
      activeModel: "gemini-3.1-pro-high",
      policyGuard,
      ownerVerified: true,
      singleOwnerGroupMode: false,
    });
    assert.equal(agyMultiUser.ok, false);
    if (!agyMultiUser.ok) {
      assert.match(agyMultiUser.error, /AGY_MULTI_USER_FORBIDDEN/);
    }

    // 2. Unsigned Pi Google AI Ultra: allowed in verified single-owner QQ group, locked for multi-user
    const piSingleOwner = resolveCompliantQqGroupProvider({
      groupId: "945310176",
      activeProvider: "pi",
      activeModel: "google-ai-ultra/gemini-3.1-pro-preview",
      policyGuard,
      ownerVerified: true,
      singleOwnerGroupMode: true,
    });
    assert.equal(piSingleOwner.ok, true);
    const piSnapshot = evaluateQqGroupComplianceSnapshot({
      activeProvider: "pi",
      activeModel: "google-ai-ultra/gemini-3.1-pro-preview",
      policyGuard,
    });
    assert.equal(piSnapshot.isPersonalSubscription, true);
    assert.equal(piSnapshot.isGooglePersonalSubscription, true);
    assert.equal(piSnapshot.ownerOnlyLockRequired, true);
    assert.equal(piSnapshot.canAddOtherResponders, false);

    // 3. Option A: Non-Google external OAuth (opencode) is owner-only when unsigned, unlocks multi-user after signing waiver + Switch B
    const openCodeUnsigned = evaluateQqGroupComplianceSnapshot({
      activeProvider: "opencode",
      activeModel: "openai/gpt-5.4",
      policyGuard,
    });
    assert.equal(openCodeUnsigned.isPersonalSubscription, true);
    assert.equal(openCodeUnsigned.isGooglePersonalSubscription, false);
    assert.equal(openCodeUnsigned.ownerOnlyLockRequired, true);

    waiverStore.updateWaiver({
      signed: true,
      waiverVersion: "v3-unified-2026",
      allowAntigravityAsControlledAgent: false,
      allowExternalSubscriptionAgentsInSwarm: true,
    });
    const openCodeSigned = evaluateQqGroupComplianceSnapshot({
      activeProvider: "opencode",
      activeModel: "openai/gpt-5.4",
      policyGuard,
    });
    assert.equal(openCodeSigned.ownerOnlyLockRequired, false);
    assert.equal(openCodeSigned.canAddOtherResponders, true);

    // AGY remains owner-only even after signing waiver!
    const agySignedSnapshot = evaluateQqGroupComplianceSnapshot({
      activeProvider: "antigravity",
      activeModel: "gemini-3.1-pro-high",
      policyGuard,
    });
    assert.equal(agySignedSnapshot.ownerOnlyLockRequired, true);
    assert.equal(agySignedSnapshot.canAddOtherResponders, false);

    // 4. Pure-@ empty message produces semantic fallback instead of "Inbound group message is empty."
    const chiefManager = new ChiefThreadManager({
      dataDir: dir,
      defaultProvider: "dsh",
      defaultSecretaryName: "区区",
    });
    chiefManager.init();
    const capturedPrompts: string[] = [];
    const pool = new GroupChatWorkerPool({
      chiefManager,
      debounceMs: 0,
      resolveInvocation: async ({ prompt }) => {
        capturedPrompts.push(prompt);
        return {
          mode: "acp-single-turn",
          executablePath: "mock",
          label: "mock",
          args: [],
          prompt,
          provider: "dsh",
        };
      },
      runAcp: async () => ({
        ok: true,
        output: "在哒主人～",
        timedOut: false,
      }),
    });
    const pureAtRes = await pool.enqueue({
      callerScope: "qq_group:945310176",
      channel: "qq_group",
      groupId: "945310176",
      message: "   ",
      groupContext: {
        mentionsBot: true,
        ownerOnlyResponderMode: true,
      },
    });
    assert.equal(pureAtRes.ok, true);
    assert.equal(pureAtRes.reply, "在哒主人～");
    assert.ok(capturedPrompts[0]?.includes("仅 @ 了你"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GroupChatWorkerPool isolates owner and guest ACP resumeSessionId scopes within the same QQ group", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prismux-group-acp-iso-"));
  const memoryStore = new SqliteMemoryStore({
    dbPath: join(dir, "memory.db"),
    machineId: "test-host",
    embeddingDimensions: 16,
    enableWal: true,
    maintenanceIntervalMs: 0,
  });
  await memoryStore.initialize();
  try {
    const chiefManager = new ChiefThreadManager({
      dataDir: dir,
      defaultProvider: "dsh",
      defaultSecretaryName: "区区",
    });
    chiefManager.init();
    const sessionManager = new ChiefSessionManager({
      dataDir: dir,
      memoryStore,
      machineId: "test-host",
    });

    const acpCalls: Array<{
      resumeSessionId?: string;
      resumePrompt?: string;
    }> = [];
    let sessionSeq = 0;
    const pool = new GroupChatWorkerPool({
      chiefManager,
      sessionManager,
      debounceMs: 0,
      resolveInvocation: async ({ prompt }) => ({
        mode: "acp-single-turn",
        executablePath: "mock",
        label: "mock",
        args: [],
        prompt,
        provider: "dsh",
      }),
      runAcp: async (spec) => {
        acpCalls.push({
          ...(spec.resumeSessionId ? { resumeSessionId: spec.resumeSessionId } : {}),
          ...(spec.resumePrompt ? { resumePrompt: spec.resumePrompt } : {}),
        });
        const sid = spec.resumeSessionId ?? `acp-sess-${++sessionSeq}`;
        return {
          ok: true,
          output: `回复-${acpCalls.length}`,
          timedOut: false,
          providerSessionId: sid,
          resumed: Boolean(spec.resumeSessionId),
        };
      },
    });

    // 1. Owner turn 1 establishes owner ACP session (acp-sess-1)
    await pool.enqueue({
      callerScope: "qq_group:945310176",
      channel: "qq_group",
      groupId: "945310176",
      senderId: "1661715118",
      senderName: "主人",
      ownerVerified: true,
      message: "主人第一句",
      groupContext: { ownerQqId: "1661715118", ownerVerified: true },
    });

    // 2. Guest turn 1 in SAME group must NOT reuse owner's acp-sess-1
    await pool.enqueue({
      callerScope: "qq_group:945310176",
      channel: "qq_group",
      groupId: "945310176",
      senderId: "22222222",
      senderName: "路人甲",
      ownerVerified: false,
      message: "群友第一句",
      groupContext: { ownerQqId: "1661715118", ownerVerified: false },
    });

    // 3. Owner turn 2 resumes owner's acp-sess-1 with incremental delta prompt
    await pool.enqueue({
      callerScope: "qq_group:945310176",
      channel: "qq_group",
      groupId: "945310176",
      senderId: "1661715118",
      senderName: "主人",
      ownerVerified: true,
      message: "主人第二句",
      groupContext: { ownerQqId: "1661715118", ownerVerified: true },
    });

    // 4. Guest turn 2 resumes guest's acp-sess-2 (never owner's)
    await pool.enqueue({
      callerScope: "qq_group:945310176",
      channel: "qq_group",
      groupId: "945310176",
      senderId: "22222222",
      senderName: "路人甲",
      ownerVerified: false,
      message: "群友第二句",
      groupContext: { ownerQqId: "1661715118", ownerVerified: false },
    });

    assert.equal(acpCalls.length, 4);
    assert.equal(acpCalls[0]?.resumeSessionId, undefined);
    assert.equal(acpCalls[1]?.resumeSessionId, undefined);
    assert.equal(acpCalls[2]?.resumeSessionId, "acp-sess-1");
    assert.ok(acpCalls[2]?.resumePrompt?.includes("主人第二句"));
    assert.equal(acpCalls[3]?.resumeSessionId, "acp-sess-2");
    assert.ok(acpCalls[3]?.resumePrompt?.includes("群友第二句"));
  } finally {
    memoryStore.close();
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows SQLite WAL handle may linger briefly after close in temp dir cleanup.
    }
  }
});
