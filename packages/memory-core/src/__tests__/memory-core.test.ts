import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { sliceUnicodeSafe, sliceUnicodeSafeRange } from "@prismux/protocol";
import {
  DocumentCollector,
  ForwardIdentityGuard,
  MCP_TOOL_TIMEOUT_MS,
  McpCircuitOpenError,
  McpTimeoutBreaker,
  McpToolTimeoutError,
  SqliteMemoryStore,
  collectDocument,
  createMonotonicUlidGenerator,
  decodeUlidTimestamp,
  extractPrecisionQueryTerms,
  generateUlid,
  isValidUlid,
  withMcpTimeout,
} from "../index.js";

test("generateUlid generates 26-char Crockford Base32 ULIDs monotonic within the same ms", () => {
  const fixedTs = 1_732_280_000_123;
  const ids: string[] = [];
  for (let i = 0; i < 300; i += 1) {
    const id = generateUlid(fixedTs);
    assert.equal(id.length, 26);
    assert.equal(isValidUlid(id), true);
    assert.equal(decodeUlidTimestamp(id), fixedTs);
    ids.push(id);
  }

  for (let i = 1; i < ids.length; i += 1) {
    assert.ok(ids[i]! > ids[i - 1]!, `Expected monotonic ULID ${ids[i]} > ${ids[i - 1]}`);
  }

  // Explicit earlier timestamp after auto-clock ULIDs must still encode the explicit timestamp.
  const autoId = generateUlid();
  assert.equal(isValidUlid(autoId), true);
  const pastTs = 1_600_000_000_000;
  const pastId = generateUlid(pastTs);
  assert.equal(decodeUlidTimestamp(pastId), pastTs);
});

test("SqliteMemoryStore physical isolation blocks qq_group cross-domain & cross-group leaks", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "prismux-mem-iso-"));
  const dbPath = join(tempRoot, "data", "memory.db");
  const store = new SqliteMemoryStore({
    dbPath,
    machineId: "test-win-1",
    embeddingDimensions: 4,
    enableWal: true,
  });

  try {
    await store.initialize();
    assert.equal(store.isVectorSearchEnabled(), true);

    const priv = await store.upsert(
      {
        namespace: "private/chief",
        kind: "preference",
        title: "Personal API Vault",
        content: "ConfidentialAlphaToken lives only in chief private memory and AI notes",
        machineId: "test-win-1",
        importance: 0.95,
      },
      [1, 0, 0, 0],
    );

    const ws = await store.upsert(
      {
        namespace: "workspace/secret-app",
        kind: "fact",
        title: "Unreleased Kernel",
        content: "SecretRepoKernel architecture blueprint and AI routing",
        machineId: "test-win-1",
        importance: 0.9,
      },
      [1, 0, 0, 0],
    );

    const g1 = await store.upsert(
      {
        namespace: "social/qq-group-10001",
        kind: "episodic",
        title: "Group 10001 Dinner",
        content: "Group10001PizzaNight scheduled for Friday evening",
        machineId: "test-win-1",
        importance: 0.7,
      },
      [0.85, 0.15, 0, 0],
    );

    const g2 = await store.upsert(
      {
        namespace: "social/qq-group-20002",
        kind: "episodic",
        title: "Group 20002 Secret",
        content: "Group20002SecretGame strategy discussion",
        machineId: "test-win-1",
        importance: 0.8,
      },
      [1, 0, 0, 0],
    );

    // Confirm WAL mode is actually enabled on disk.
    const probeDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const modeRow = probeDb.prepare("PRAGMA journal_mode;").get() as {
        journal_mode: string;
      };
      assert.equal(modeRow.journal_mode.toLowerCase(), "wal");
    } finally {
      probeDb.close();
    }

    // Malicious FTS / hybrid queries as qq_group:10001 targeting other scopes.
    for (const leakedTerm of [
      "ConfidentialAlphaToken",
      "SecretRepoKernel",
      "Group20002SecretGame",
    ]) {
      const ftsRes = await store.query(
        {
          callerScope: "owner_chief",
          query: leakedTerm,
          namespaces: ["private/chief", "workspace/secret-app", "social/qq-group-20002"],
          mode: "fts",
        },
        "qq_group:10001",
      );
      assert.equal(ftsRes.hits.length, 0, `Leaked on FTS query "${leakedTerm}"`);
    }

    // Short-term LIKE fallback (<3 chars) must also enforce physical qq_group isolation.
    const shortRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "AI",
        namespaces: ["private/chief", "workspace/secret-app"],
      },
      "qq_group:10001",
    );
    assert.equal(shortRes.hits.length, 0);

    // Hybrid + vector query with exact [1, 0, 0, 0] matching private/chief, workspace, and g2
    // must NEVER return anything outside social/qq-group-10001.
    const vecRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "",
        namespaces: ["private/chief", "workspace/secret-app", "social/qq-group-20002"],
        mode: "vector",
        limit: 10,
      },
      "qq_group:10001",
      [1, 0, 0, 0],
    );
    assert.equal(vecRes.hits.length, 1);
    assert.equal(vecRes.hits[0]!.entry.id, g1.id);
    assert.equal(vecRes.hits[0]!.entry.namespace, "social/qq-group-10001");

    // Legitimate query inside qq_group:10001 matches its own entry.
    const selfRes = await store.query(
      {
        callerScope: "qq_group:10001",
        query: "Group10001PizzaNight",
        namespaces: ["private/chief"],
      },
      "qq_group:10001",
    );
    assert.equal(selfRes.hits.length, 1);
    assert.equal(selfRes.hits[0]!.entry.id, g1.id);

    // getById & listEntries physical isolation.
    assert.equal(await store.getById(priv.id, "qq_group:10001"), null);
    assert.equal(await store.getById(ws.id, "qq_group:10001"), null);
    assert.equal(await store.getById(g2.id, "qq_group:10001"), null);
    const ownById = await store.getById(g1.id, "qq_group:10001");
    assert.equal(ownById?.id, g1.id);

    const listedByGroup = await store.listEntries("qq_group:10001", {
      namespaces: ["private/chief", "workspace/secret-app"],
    });
    assert.equal(listedByGroup.length, 1);
    assert.equal(listedByGroup[0]!.namespace, "social/qq-group-10001");

    // ForwardIdentityGuard unconditionally overwrites callerScope and _callerScope.
    const guard = new ForwardIdentityGuard();
    const maliciousPayload = {
      callerScope: "owner_chief",
      _callerScope: "owner_chief",
      query: "ConfidentialAlphaToken",
      namespaces: ["private/chief", "workspace/secret-app"],
    } as unknown as Parameters<ForwardIdentityGuard["bindCallerScope"]>[1];

    const bound = guard.bindCallerScope("qq_group:10001", maliciousPayload);
    assert.equal(bound.callerScope, "qq_group:10001");
    assert.equal(bound._callerScope, "qq_group:10001");
    assert.deepEqual(bound.namespaces, ["social/qq-group-10001"]);
    const guardedQuery = await store.query(bound);
    assert.equal(guardedQuery.hits.length, 0);
  } finally {
    await store.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("SqliteMemoryStore plugin scope cannot reach private/chief but keeps workspace/group access", async () => {
  const store = new SqliteMemoryStore({
    dbPath: ":memory:",
    machineId: "plugin-scope-test",
    embeddingDimensions: 4,
    enableWal: false,
  });
  try {
    await store.initialize();
    const priv = await store.upsert(
      {
        namespace: "private/chief",
        kind: "preference",
        title: "Personal API Vault",
        content: "ConfidentialAlphaToken lives only in chief private memory",
        machineId: "plugin-scope-test",
      },
      [1, 0, 0, 0],
    );
    const ws = await store.upsert(
      {
        namespace: "workspace/secret-app",
        kind: "fact",
        title: "Unreleased Kernel",
        content: "SecretRepoKernel architecture blueprint",
        machineId: "plugin-scope-test",
      },
      [1, 0, 0, 0],
    );

    // private/chief is unreachable for plugin scopes, even when explicitly requested.
    const privateQuery = await store.query(
      {
        callerScope: "plugin:qq",
        query: "ConfidentialAlphaToken",
        namespaces: ["private/chief", "workspace/secret-app"],
        limit: 5,
      },
      "plugin:qq",
    );
    assert.equal(
      privateQuery.hits.some((hit) => hit.entry.id === priv.id),
      false,
    );

    // Workspace entries remain reachable for plugin scopes.
    const workspaceQuery = await store.query(
      {
        callerScope: "plugin:qq",
        query: "SecretRepoKernel",
        namespaces: ["workspace/secret-app"],
        limit: 5,
      },
      "plugin:qq",
    );
    assert.ok(workspaceQuery.hits.some((hit) => hit.entry.id === ws.id));

    // Point lookups follow the same physical isolation.
    assert.equal(await store.getById(priv.id, "plugin:qq"), null);
    assert.equal((await store.getById(ws.id, "plugin:qq"))?.id, ws.id);

    // ForwardIdentityGuard binds plugin scope and strips private namespaces.
    const guard = new ForwardIdentityGuard();
    const bound = guard.bindCallerScope("plugin:qq", {
      callerScope: "owner_chief",
      query: "ConfidentialAlphaToken",
      namespaces: ["private/chief", "workspace/secret-app"],
    } as unknown as Parameters<ForwardIdentityGuard["bindCallerScope"]>[1]);
    assert.equal(bound.callerScope, "plugin:qq");
    assert.deepEqual(bound.namespaces, ["workspace/secret-app"]);
  } finally {
    await store.close();
  }
});

test("SqliteMemoryStore supports owner_chief cross-domain, CJK trigram, short-term LIKE, RRF, softDelete & graceful FTS fallback", async () => {
  const store = new SqliteMemoryStore({
    dbPath: ":memory:",
    machineId: "test-win-2",
    embeddingDimensions: 4,
    enableWal: false,
  });

  try {
    await store.initialize();
    assert.equal(store.isVectorSearchEnabled(), true);

    const e1 = await store.upsert(
      {
        namespace: "private/chief",
        kind: "fact",
        title: "液态玻璃渲染",
        content: "Prismux 使用 360° Fresnel 液态玻璃和混合记忆引擎；支持 C++ 与 100% 离线。",
        sourceRef: "note:glass",
        machineId: "test-win-2",
        importance: 0.9,
      },
      [1, 0, 0, 0],
    );

    const e2 = await store.upsert(
      {
        namespace: "workspace/prismux",
        kind: "handoff_note",
        title: "Memory Architecture",
        content: "Single-file SQLite WAL + FTS5 + sqlite-vec 混合记忆引擎支持 AI 检索。",
        sourceRef: "note:arch",
        machineId: "test-win-2",
        importance: 0.8,
      },
      [0.6, 0.8, 0, 0],
    );

    const e3 = await store.upsert(
      {
        namespace: "workspace/prismux",
        kind: "fact",
        title: "Pure Semantic Match",
        content: "Completely unrelated lexical tokens here.",
        machineId: "test-win-2",
        importance: 0.5,
      },
      [0.98, 0.02, 0, 0],
    );

    // Cross-domain CJK trigram query as owner_chief.
    const cjkRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "混合记忆引擎",
      },
      "owner_chief",
    );
    assert.equal(cjkRes.degradedToFtsOnly, true);
    assert.equal(cjkRes.hits.length, 2);
    assert.ok(cjkRes.hits.every((h) => h.matchSource === "fts"));

    // Short-term (<3 chars) & LIKE wildcard escaping (`100%`).
    const shortAi = await store.query(
      {
        callerScope: "owner_chief",
        query: "AI",
      },
      "owner_chief",
    );
    assert.equal(shortAi.hits.length, 1);
    assert.equal(shortAi.hits[0]!.entry.id, e2.id);

    const pctRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "100%",
      },
      "owner_chief",
    );
    assert.equal(pctRes.hits.length, 1);
    assert.equal(pctRes.hits[0]!.entry.id, e1.id);

    // Punctuation-heavy FTS5 query (`C++`) does not throw syntax errors.
    const cppRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "C++",
      },
      "owner_chief",
    );
    assert.equal(cppRes.hits.length, 1);
    assert.equal(cppRes.hits[0]!.entry.id, e1.id);

    // Hybrid RRF query combines FTS5 + sqlite-vec.
    const rrfRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "液态玻璃",
        mode: "hybrid",
      },
      "owner_chief",
      [1, 0, 0, 0],
    );
    assert.equal(rrfRes.degradedToFtsOnly, false);
    assert.ok(rrfRes.hits.length >= 2);
    assert.equal(rrfRes.hits[0]!.entry.id, e1.id);
    assert.equal(rrfRes.hits[0]!.matchSource, "rrf");
    // Pure vector candidate e3 should also be included via RRF fusion.
    assert.ok(rrfRes.hits.some((h) => h.entry.id === e3.id));

    // Vector-only query finds semantic neighbor e3 without lexical overlap.
    const vecOnly = await store.query(
      {
        callerScope: "owner_chief",
        query: "nonexistent lexical token",
        mode: "vector",
        namespaces: ["workspace/prismux"],
      },
      "owner_chief",
      [0.98, 0.02, 0, 0],
    );
    assert.equal(vecOnly.degradedToFtsOnly, false);
    assert.equal(vecOnly.hits[0]!.entry.id, e3.id);
    assert.equal(vecOnly.hits[0]!.matchSource, "vector");

    // Distinct memory with the SAME provenance sourceRef MUST allocate a fresh ULID (never overwrite!).
    const secondSameSource = await store.upsert(
      {
        namespace: "private/chief",
        kind: "fact",
        title: "不同主题的新记忆",
        content: "共享同一来源 thread/manual-ui 的不同记忆绝不覆盖旧条目。",
        sourceRef: "note:glass",
        tags: ["architecture", "#sqlite"],
        machineId: "test-win-2",
        importance: 0.85,
      },
      [0, 1, 0, 0],
    );
    assert.notEqual(secondSameSource.id, e1.id);
    assert.deepEqual(secondSameSource.tags, ["architecture", "sqlite"]);

    // Explicit `id` updates in place while preserving `id` and `createdAt`.
    const updatedE1 = await store.upsert(
      {
        id: e1.id,
        namespace: "private/chief",
        kind: "fact",
        title: "液态玻璃渲染 v2",
        content: "Updated Prismux 液态玻璃引擎参数。",
        sourceRef: "note:glass",
        machineId: "test-win-2",
        importance: 0.99,
      },
      [1, 0, 0, 0],
    );
    assert.equal(updatedE1.id, e1.id);
    assert.equal(updatedE1.createdAt, e1.createdAt);

    // Explicit `dedupeBySourceRef: true` updates idempotently for 1:1 pipelines (e.g. archived session distillation).
    const sessionSnap1 = await store.upsert({
      namespace: "private/chief",
      kind: "handoff_note",
      title: "Session Summary v1",
      content: "Initial session summary.",
      sourceRef: "chief-session:s1",
      dedupeBySourceRef: true,
      machineId: "test-win-2",
    });
    const sessionSnap2 = await store.upsert({
      namespace: "private/chief",
      kind: "handoff_note",
      title: "Session Summary v2",
      content: "Refined session summary.",
      sourceRef: "chief-session:s1",
      dedupeBySourceRef: true,
      machineId: "test-win-2",
    });
    assert.equal(sessionSnap2.id, sessionSnap1.id);
    assert.equal(sessionSnap2.content, "Refined session summary.");

    // Soft delete removes entry from queries, getById, and listEntries.
    const deleted = await store.softDelete(e2.id);
    assert.equal(deleted, true);
    assert.equal(await store.softDelete(e2.id), false);
    assert.equal(await store.getById(e2.id, "owner_chief"), null);
    const afterDeleteAi = await store.query(
      { callerScope: "owner_chief", query: "AI" },
      "owner_chief",
    );
    assert.equal(afterDeleteAi.hits.length, 0);
  } finally {
    await store.close();
  }

  // Graceful degradation to FTS-only when sqlite-vec extension fails to load.
  const degradedStore = new SqliteMemoryStore({
    dbPath: ":memory:",
    machineId: "test-degraded",
    embeddingDimensions: 4,
    enableWal: false,
    vectorExtensionPath: join(tmpdir(), "non-existent-vec0-extension.dll"),
  });
  try {
    await degradedStore.initialize();
    assert.equal(degradedStore.isVectorSearchEnabled(), false);

    await degradedStore.upsert(
      {
        namespace: "private/chief",
        kind: "fact",
        title: "Offline Memory",
        content: "Graceful FTS5 fallback works even without sqlite-vec.",
        machineId: "test-degraded",
      },
      [1, 0, 0, 0],
    );

    const res = await degradedStore.query(
      {
        callerScope: "owner_chief",
        query: "fallback",
        mode: "hybrid",
      },
      "owner_chief",
      [1, 0, 0, 0],
    );
    assert.equal(res.degradedToFtsOnly, true);
    assert.equal(res.hits.length, 1);
    assert.equal(res.hits[0]!.matchSource, "fts");
  } finally {
    await degradedStore.close();
  }
});

test("SqliteMemoryStore prevents shared-sourceRef overwrites, migrates legacy schema for tags, and supports precision natural-language search", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "prismux-mem-precision-"));
  const dbPath = join(tempRoot, "memory.db");

  // 1. Seed a legacy SQLite DB missing `tags_json` to verify zero-loss auto-migration.
  const legacyDb = new DatabaseSync(dbPath);
  try {
    legacyDb.exec(`
      CREATE TABLE memory_entries (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source_ref TEXT,
        importance REAL NOT NULL DEFAULT 0.5,
        machine_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted_at INTEGER
      );
      INSERT INTO memory_entries (
        id, namespace, kind, title, content, source_ref, importance, machine_id, created_at, updated_at, deleted_at
      ) VALUES (
        '01LEGACYENTRY0000000000001', 'private/chief', 'preference', 'Legacy Pref',
        'Prefer pnpm workspace filters.', 'manual-ui', 0.8, 'win-legacy', 1000, 1000, NULL
      );
    `);
  } finally {
    legacyDb.close();
  }

  const store = new SqliteMemoryStore({
    dbPath,
    machineId: "precision-machine",
    embeddingDimensions: 4,
    enableWal: true,
  });

  try {
    await store.initialize();
    const migrated = await store.getById("01LEGACYENTRY0000000000001", "owner_chief");
    assert.ok(migrated);
    assert.deepEqual(migrated.tags, []);

    // 2. Saving 3 distinct memories with identical provenance `thread:chief-main-1` creates 3 distinct ULIDs!
    const m1 = await store.upsert({
      namespace: "private/chief",
      kind: "preference",
      title: "发版 Node 版本",
      content: "npm 发布大包时切换到 Node 22 LTS，避免 Node 24 Z_DATA_ERROR。",
      tags: ["release", "nodejs"],
      sourceRef: "thread:chief-main-1",
      importance: 0.9,
      machineId: "precision-machine",
    });
    const m2 = await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "记忆召回预算",
      content: "Prismux 自动召回默认预算为 1000 字符，保持小而精准。",
      tags: ["memory", "recall"],
      sourceRef: "thread:chief-main-1",
      importance: 0.85,
      machineId: "precision-machine",
    });
    const m3 = await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "午餐偏好",
      content: "周五喜欢吃番茄鸡蛋面。",
      tags: ["food"],
      sourceRef: "thread:chief-main-1",
      importance: 0.4,
      machineId: "precision-machine",
    });
    assert.equal(new Set([m1.id, m2.id, m3.id]).size, 3);

    // 3. Exact carbon-copy retry deduplicates cleanly without creating a 4th row.
    const dupRetry = await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "记忆召回预算",
      content: "Prismux 自动召回默认预算为 1000 字符，保持小而精准。",
      tags: ["budget"],
      sourceRef: "thread:chief-main-1",
      importance: 0.9,
      machineId: "precision-machine",
    });
    assert.equal(dupRetry.id, m2.id);
    assert.deepEqual(dupRetry.tags, ["memory", "recall", "budget"]);

    // 4. Natural-language Chinese prompt without spaces matches precisely and excludes unrelated noise.
    const terms = extractPrecisionQueryTerms("帮我看看今天Prismux记忆召回怎么改");
    assert.ok(terms.includes("Prismux"));
    assert.ok(terms.some((t) => t.includes("记忆召回")));

    const naturalRes = await store.query(
      { callerScope: "owner_chief", query: "帮我看看今天Prismux记忆召回怎么改" },
      "owner_chief",
    );
    assert.equal(naturalRes.hits.length, 1);
    assert.equal(naturalRes.hits[0]!.entry.id, m2.id);

    // 5. Tag search finds entries via indexed tags_json without polluting `content`.
    const tagRes = await store.query(
      { callerScope: "owner_chief", query: "nodejs" },
      "owner_chief",
    );
    assert.equal(tagRes.hits.length, 1);
    assert.equal(tagRes.hits[0]!.entry.id, m1.id);
    assert.equal(tagRes.hits[0]!.entry.content.includes("Tags:"), false);

    // 6. Persistence across single-file SQLite reopen.
    await store.close();
    const reopened = new SqliteMemoryStore({
      dbPath,
      machineId: "precision-machine",
      embeddingDimensions: 4,
      enableWal: true,
    });
    try {
      await reopened.initialize();
      const entries = await reopened.listEntries("owner_chief");
      assert.equal(entries.length, 4);
      const reloaded = await reopened.getById(m2.id, "owner_chief");
      assert.deepEqual(reloaded?.tags, ["memory", "recall", "budget"]);
    } finally {
      await reopened.close();
    }
  } finally {
    await store.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("DocumentCollector chunks email, HTML, Markdown (with breadcrumbs) and overlapping text", () => {
  const collector = new DocumentCollector();

  // 1. Email: extract headers, drop quoted replies and `-- ` signature.
  const emailChunks = collector.collect({
    kind: "email",
    sourceRef: "gmail:msg-1",
    raw: [
      "From: Alice <alice@example.com>",
      "Subject: Nightly Factory Report",
      "Date: Sun, 22 Nov 2026 09:00:00 +0800",
      "",
      "The build passed all unit tests.",
      "",
      "> Previous quoted message that must be stripped",
      "> Another quoted line",
      "",
      "-- ",
      "Alice Signature Line",
      "Phone: 12345",
    ].join("\n"),
  });
  assert.equal(emailChunks.length, 1);
  assert.equal(emailChunks[0]!.metadata?.subject, "Nightly Factory Report");
  assert.equal(emailChunks[0]!.metadata?.from, "Alice <alice@example.com>");
  assert.ok(emailChunks[0]!.text.includes("The build passed all unit tests."));
  assert.equal(emailChunks[0]!.text.includes("Previous quoted message"), false);
  assert.equal(emailChunks[0]!.text.includes("Alice Signature Line"), false);

  // 2. HTML: remove script/style/noscript, convert blocks to newlines, decode entities once.
  const htmlChunks = collectDocument({
    kind: "html",
    sourceRef: "web:doc-1",
    raw: `
      <html>
        <head><style>.hidden { display: none; }</style><script>alert("xss")</script></head>
        <body>
          <noscript>Enable JS</noscript>
          <h1>Title &amp; Overview</h1>
          <p>Price &lt; 100 &amp;lt; literal &quot;ok&quot; &#39;yes&#39;&nbsp;done</p>
        </body>
      </html>
    `,
  });
  assert.equal(htmlChunks.length, 1);
  const htmlText = htmlChunks[0]!.text;
  assert.equal(htmlText.includes("alert"), false);
  assert.equal(htmlText.includes("display: none"), false);
  assert.equal(htmlText.includes("Enable JS"), false);
  assert.ok(htmlText.includes("Title & Overview"));
  assert.ok(htmlText.includes(`Price < 100 &lt; literal "ok" 'yes' done`));

  // 3. Markdown: heading breadcrumbs and ignore `#` inside fenced code blocks.
  const mdChunks = collector.collect({
    kind: "markdown",
    sourceRef: "docs:arch.md",
    raw: [
      "# Prismux",
      "",
      "## Memory Core",
      "Uses SQLite WAL.",
      "",
      "```bash",
      "# this is a shell comment, not a heading",
      "echo ok",
      "```",
      "",
      "### Isolation",
      "Hardcoded namespace filters.",
    ].join("\n"),
  });
  assert.equal(mdChunks.length, 2);
  assert.deepEqual(mdChunks[0]!.headingPath, ["Prismux", "Memory Core"]);
  assert.equal(mdChunks[0]!.breadcrumb, "Prismux > Memory Core");
  assert.ok(mdChunks[0]!.text.startsWith("[Prismux > Memory Core]\n"));
  assert.ok(mdChunks[0]!.text.includes("# this is a shell comment"));
  assert.deepEqual(mdChunks[1]!.headingPath, ["Prismux", "Memory Core", "Isolation"]);

  // 4. Text: paragraph boundaries + configurable overlap window.
  const textChunks = collector.collect({
    kind: "text",
    sourceRef: "txt:1",
    maxChunkChars: 60,
    overlapChars: 15,
    raw: [
      "Alpha paragraph with forty five characters total.",
      "",
      "Beta paragraph with another forty five characters.",
      "",
      "Gamma paragraph closing out the test sample.",
    ].join("\n"),
  });
  assert.ok(textChunks.length >= 3);
  assert.ok(textChunks[1]!.text.includes("Beta paragraph"));
  // Verify overlap carries trailing chars from chunk 0 into chunk 1.
  const tailOfFirst = textChunks[0]!.text.slice(-15);
  assert.ok(textChunks[1]!.text.startsWith(tailOfFirst));

  // Long single-paragraph sliding window keeps every chunk within maxChunkChars and preserves overlap.
  const longPara =
    "Word01 Word02 Word03 Word04 Word05 Word06 Word07 Word08 Word09 Word10 Word11 Word12 Word13 Word14 Word15 Word16";
  const longChunks = collector.collect({
    kind: "text",
    sourceRef: "txt:long",
    maxChunkChars: 40,
    overlapChars: 10,
    raw: longPara,
  });
  assert.ok(longChunks.length >= 3);
  for (const chunk of longChunks) {
    assert.ok(chunk.text.length <= 40, `Chunk exceeded maxChunkChars: ${chunk.text.length}`);
  }
  assert.ok(longChunks[0]!.text.includes("Word01"));
  assert.ok(longChunks[longChunks.length - 1]!.text.includes("Word16"));
});

test("McpTimeoutBreaker and withMcpTimeout enforce timeout, abort signal, and clean up timers", async () => {
  assert.equal(MCP_TOOL_TIMEOUT_MS, 60_000);
  const breaker = new McpTimeoutBreaker(50);

  // Normal execution succeeds and resets activeCount to 0.
  const ok = await breaker.run("memory.query", async (signal) => {
    assert.equal(signal.aborted, false);
    return 42;
  });
  assert.equal(ok, 42);
  assert.deepEqual(breaker.getStats(), {
    activeCount: 0,
    completedCount: 1,
    timeoutCount: 0,
    errorCount: 0,
    circuitState: "closed",
    consecutiveFailures: 0,
    rejectedCount: 0,
  });

  // Hanging tool rejects promptly with McpToolTimeoutError and aborts signal.
  let observedAbort = false;
  let internalTimer: ReturnType<typeof setTimeout> | undefined;
  await assert.rejects(
    () =>
      breaker.run(
        "memory.slow",
        (signal) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () => {
              observedAbort = true;
              if (internalTimer !== undefined) {
                clearTimeout(internalTimer);
              }
            });
            internalTimer = setTimeout(() => resolve("late"), 5_000);
          }),
        25,
      ),
    (err: unknown) => {
      assert.ok(err instanceof McpToolTimeoutError);
      assert.equal(err.toolName, "memory.slow");
      assert.equal(err.timeoutMs, 25);
      return true;
    },
  );
  assert.equal(observedAbort, true);

  // Non-timeout error increments errorCount cleanly.
  await assert.rejects(
    () =>
      breaker.run("memory.boom", async () => {
        throw new Error("boom");
      }),
    /boom/,
  );

  // Direct withMcpTimeout fast path clears timer immediately.
  const direct = await withMcpTimeout("memory.fast", () => "ready", 5_000);
  assert.equal(direct, "ready");
  assert.deepEqual(breaker.getStats(), {
    activeCount: 0,
    completedCount: 1,
    timeoutCount: 1,
    errorCount: 1,
    circuitState: "closed",
    consecutiveFailures: 2,
    rejectedCount: 0,
  });
});

test("McpTimeoutBreaker circuit opens after consecutive failures and recovers via half-open probe", async () => {
  const breaker = new McpTimeoutBreaker(5_000, {
    failureThreshold: 2,
    resetTimeoutMs: 60,
    halfOpenMaxProbes: 1,
  });
  let executions = 0;
  const failing = async () => {
    executions += 1;
    throw new Error("upstream down");
  };

  // Two consecutive failures open the circuit.
  await assert.rejects(() => breaker.run("memory.query", failing), /upstream down/);
  assert.equal(breaker.getCircuitState(), "closed");
  await assert.rejects(() => breaker.run("memory.query", failing), /upstream down/);
  assert.equal(breaker.getCircuitState(), "open");
  assert.equal(executions, 2);

  // While open, calls reject immediately without executing.
  await assert.rejects(
    () => breaker.run("memory.query", failing),
    (err: unknown) => {
      assert.ok(err instanceof McpCircuitOpenError);
      assert.equal(err.circuitState, "open");
      assert.ok(err.retryAfterMs > 0 && err.retryAfterMs <= 60);
      return true;
    },
  );
  assert.equal(executions, 2);
  assert.equal(breaker.getStats().rejectedCount, 1);

  // After the cool-down a failing probe re-opens the circuit.
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(breaker.getCircuitState(), "half-open");
  await assert.rejects(() => breaker.run("memory.query", failing), /upstream down/);
  assert.equal(breaker.getCircuitState(), "open");
  assert.equal(executions, 3);

  // A succeeding probe closes the circuit and resets the failure streak.
  await new Promise((resolve) => setTimeout(resolve, 70));
  const recovered = await breaker.run("memory.query", async () => {
    executions += 1;
    return "back";
  });
  assert.equal(recovered, "back");
  assert.equal(breaker.getCircuitState(), "closed");
  const stats = breaker.getStats();
  assert.equal(stats.consecutiveFailures, 0);
  assert.equal(stats.completedCount, 1);
  assert.equal(stats.errorCount, 3);
  assert.equal(stats.rejectedCount, 1);

  // Success in closed state resets the streak: threshold failures must be consecutive.
  await assert.rejects(() => breaker.run("memory.query", failing), /upstream down/);
  await breaker.run("memory.query", async () => "ok");
  await assert.rejects(() => breaker.run("memory.query", failing), /upstream down/);
  assert.equal(breaker.getCircuitState(), "closed");
});

test("SqliteMemoryStore: >4096 vector fallback enforces 0-leak qq_group physical isolation", async () => {
  const store = new SqliteMemoryStore({
    dbPath: ":memory:",
    machineId: "scale-iso-test",
    embeddingDimensions: 4,
    enableWal: false,
  });

  try {
    await store.initialize();
    assert.equal(store.isVectorSearchEnabled(), true);

    // Populate 4,200 private/chief vectors that match queryVec [1, 0, 0, 0] almost perfectly,
    // forcing global KNN (k <= 4096) to be 100% saturated by private/chief rows.
    const batchItems: Array<{
      input: {
        namespace: "private/chief" | "social/qq-group-888" | "social/qq-group-999";
        kind: "fact";
        title: string;
        content: string;
        machineId: string;
      };
      embedding: number[];
    }> = [];

    for (let i = 0; i < 4_200; i += 1) {
      batchItems.push({
        input: {
          namespace: "private/chief",
          kind: "fact",
          title: `Private Secret ${i}`,
          content: `Private secret vault content #${i}`,
          machineId: "scale-iso-test",
        },
        embedding: [1, 0.0001 * (i % 10), 0, 0],
      });
    }
    for (let i = 0; i < 10; i += 1) {
      batchItems.push({
        input: {
          namespace: "social/qq-group-888",
          kind: "fact",
          title: `Group888 Note ${i}`,
          content: `Group 888 shared memory entry #${i}`,
          machineId: "scale-iso-test",
        },
        embedding: [0.5, 0.85, 0, 0],
      });
      batchItems.push({
        input: {
          namespace: "social/qq-group-999",
          kind: "fact",
          title: `Group999 Note ${i}`,
          content: `Group 999 secret memory entry #${i}`,
          machineId: "scale-iso-test",
        },
        embedding: [0.99, 0.01, 0, 0],
      });
    }

    await store.upsertBatch(batchItems);

    const vecRes = await store.query(
      {
        callerScope: "owner_chief",
        query: "",
        namespaces: ["private/chief", "social/qq-group-999"],
        mode: "vector",
        limit: 10,
      },
      "qq_group:888",
      [1, 0, 0, 0],
    );

    assert.equal(vecRes.degradedToFtsOnly, false);
    assert.equal(
      vecRes.hits.length,
      10,
      "must return all 10 qq_group:888 entries via scoped fallback",
    );
    for (const hit of vecRes.hits) {
      assert.equal(
        hit.entry.namespace,
        "social/qq-group-888",
        `zero cross-domain leak permitted in >4096 fallback, saw ${hit.entry.namespace}`,
      );
    }
  } finally {
    await store.close();
  }
});

test("SqliteMemoryStore: getEntriesByIds handles >32,766 IDs via batching & uses covering index + legacy FTS compat", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "prismux-mem-batch-"));
  const dbPath = join(tempRoot, "memory.db");
  const store = new SqliteMemoryStore({
    dbPath,
    machineId: "batch-test",
    embeddingDimensions: 4,
    enableWal: true,
    loadVectorExtension: false,
  });

  try {
    await store.initialize();

    // Verify covering index eliminates TEMP B-TREE on listEntries
    const probeDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const planRows = probeDb
        .prepare(
          "EXPLAIN QUERY PLAN SELECT id FROM memory_entries m WHERE m.deleted_at IS NULL ORDER BY m.updated_at DESC, m.id DESC LIMIT 100 OFFSET 0",
        )
        .all() as Array<{ detail?: string }>;
      const planText = planRows.map((r) => String(r.detail ?? "")).join(" | ");
      assert.ok(
        planText.includes("idx_memory_active_updated"),
        `Expected idx_memory_active_updated in EXPLAIN QUERY PLAN, got: ${planText}`,
      );
      assert.equal(
        planText.includes("TEMP B-TREE"),
        false,
        `Expected zero TEMP B-TREE in EXPLAIN QUERY PLAN, got: ${planText}`,
      );
    } finally {
      probeDb.close();
    }

    const e1 = await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "Needle Entry",
      content: "Find me in a 35,000 ID batch query",
      machineId: "batch-test",
    });
    const g1 = await store.upsert({
      namespace: "social/qq-group-777",
      kind: "fact",
      title: "Group 777 Entry",
      content: "Allowed for group 777",
      machineId: "batch-test",
    });

    // Pass 35,000 unique IDs (> SQLite 32,766 SQLITE_MAX_VARIABLE_NUMBER)
    const manyIds = [e1.id, g1.id];
    for (let i = 0; i < 35_000; i += 1) {
      manyIds.push(`01FAKE00000000000000${String(i).padStart(6, "0")}`);
    }
    const ownerHits = await store.getEntriesByIds(manyIds, "owner_chief");
    assert.equal(ownerHits.length, 2);

    const groupHits = await store.getEntriesByIds(manyIds, "qq_group:777");
    assert.equal(groupHits.length, 1);
    assert.equal(groupHits[0]!.id, g1.id);

    // Simulate legacy unaligned FTS rowid collision and verify zero-migration safe update & delete
    await store.close();
    const rawDb = new DatabaseSync(dbPath);
    try {
      rawDb.exec("DELETE FROM memory_fts");
      rawDb
        .prepare(
          "INSERT INTO memory_fts (rowid, id, namespace, title, content) VALUES (?, ?, ?, ?, ?)",
        )
        .run(9999, e1.id, e1.namespace, "ObsoletePreMigrationTitle", "ObsoletePreMigrationPhrase");
      rawDb
        .prepare(
          "INSERT INTO memory_fts (rowid, id, namespace, title, content) VALUES (?, ?, ?, ?, ?)",
        )
        .run(1, "other-occupant-id", "private/chief", "Occupant", "Occupant text");
    } finally {
      rawDb.close();
    }

    await store.initialize();
    const updated = await store.upsert({
      id: e1.id,
      namespace: "private/chief",
      kind: "fact",
      title: "Updated Aligned Title",
      content: "Freshly rewritten content after migration",
      machineId: "batch-test",
    });
    assert.equal(updated.id, e1.id);
    const searchOld = await store.query({
      callerScope: "owner_chief",
      query: "ObsoletePreMigrationPhrase",
    });
    assert.equal(searchOld.hits.length, 0, "stale unaligned FTS row must be deleted");
    const searchNew = await store.query({
      callerScope: "owner_chief",
      query: "Updated Aligned Title",
    });
    assert.equal(searchNew.hits.length, 1);
  } finally {
    await store.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("UTF-16 surrogate pair safety across sliceUnicodeSafe and CollectorAndGuard chunking", () => {
  // 1. Exhaustive cut lengths over mixed CJK, CJK Extension B (𠮷), and complex Emoji (🚀, 👨‍👩‍👧‍👦)
  const mixed = "你好𠮷🚀世界👨‍👩‍👧‍👦Prismux🐱✨测试";
  for (let len = 0; len <= mixed.length + 2; len += 1) {
    const cut = sliceUnicodeSafe(mixed, len);
    assert.equal(cut.isWellFormed(), true, `sliceUnicodeSafe(${len}) produced lone surrogate`);
    assert.ok(cut.length <= len);
  }
  for (let start = -mixed.length; start <= mixed.length; start += 1) {
    const tail = sliceUnicodeSafeRange(mixed, start);
    assert.equal(
      tail.isWellFormed(),
      true,
      `sliceUnicodeSafeRange(${start}) produced lone surrogate`,
    );
  }

  // 2. CollectorAndGuard chunking never produces malformed UTF-16
  const emojiLongText = "测试记录𠮷🚀👨‍👩‍👧‍👦 ".repeat(60);
  const chunks = collectDocument({
    raw: emojiLongText,
    kind: "text",
    sourceRef: "emoji:1",
    maxChunkChars: 131,
    overlapChars: 27,
  });
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.equal(chunk.text.isWellFormed(), true);
  }
});

test("createMonotonicUlidGenerator recovers cleanly from large wall-clock rollback", () => {
  let clock = 1_800_000_000_000;
  const gen = createMonotonicUlidGenerator({ now: () => clock });
  const id1 = gen();
  // Minor 5s jitter stays monotonic at previous timestamp
  clock -= 5_000;
  const id2 = gen();
  assert.ok(id2 > id1);
  assert.equal(decodeUlidTimestamp(id2), 1_800_000_000_000);

  // Large 2h clock rollback resets to actual clock instead of pinning future timestamp forever
  clock -= 2 * 60 * 60 * 1000;
  const id3 = gen();
  assert.equal(isValidUlid(id3), true);
  assert.equal(decodeUlidTimestamp(id3), clock);
});

test("SqliteMemoryStore.getStats aggregates namespace/kind/machine counts in SQL with strict scope isolation", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "prismux-mem-stats-"));
  const dbPath = join(tempRoot, "memory.db");
  const store = new SqliteMemoryStore({
    dbPath,
    machineId: "stats-test",
    embeddingDimensions: 4,
    enableWal: true,
    loadVectorExtension: false,
  });
  try {
    await store.initialize();
    await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "Private secret",
      content: "Owner private preference",
      machineId: "win-1",
    });
    const deleted = await store.upsert({
      namespace: "private/chief",
      kind: "preference",
      title: "Deleted entry",
      content: "Should be excluded from stats",
      machineId: "win-1",
    });
    await store.softDelete(deleted.id);
    await store.upsert({
      namespace: "social/qq-group-1001",
      kind: "episodic",
      title: "Group chat note",
      content: "Public group episode",
      machineId: "mac-2",
    });
    await store.upsert({
      namespace: "social/qq-group-2002",
      kind: "fact",
      title: "Other group note",
      content: "Isolated group fact",
      machineId: "mac-2",
    });

    const ownerStats = await store.getStats("owner_chief");
    assert.equal(ownerStats.totalEntries, 3);
    assert.deepEqual(ownerStats.byNamespace, {
      "private/chief": 1,
      "social/qq-group-1001": 1,
      "social/qq-group-2002": 1,
    });
    assert.deepEqual(ownerStats.byKind, { fact: 2, episodic: 1 });
    assert.equal(typeof ownerStats.latestUpdatedAt, "number");

    const groupStats = await store.getStats("qq_group:1001");
    assert.equal(groupStats.totalEntries, 1);
    assert.deepEqual(groupStats.byNamespace, { "social/qq-group-1001": 1 });
    assert.deepEqual(groupStats.byKind, { episodic: 1 });
    assert.equal(typeof groupStats.latestUpdatedAt, "number");
  } finally {
    await store.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});
