import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteMemoryStore } from "../index.js";

test("SqliteMemoryStore query cache: verified-scope hits, isolation, clone safety, mutation invalidation", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "prismux-query-cache-"));
  const store = new SqliteMemoryStore({
    dbPath: join(tempRoot, "data", "memory.db"),
    machineId: "test-mac-1",
    embeddingDimensions: 4,
    enableWal: true,
    loadVectorExtension: false,
  });

  try {
    await store.initialize();

    const first = await store.upsert(
      {
        namespace: "private/chief",
        kind: "preference",
        title: "Alpha Vault Token",
        content: "alpha vault token confidential notes",
        machineId: "test-mac-1",
        importance: 0.9,
      },
      [1, 0, 0, 0],
    );

    const queryText = "alpha vault token";
    const q1 = await store.query(
      { callerScope: "owner_chief", query: queryText, namespaces: ["private/chief"] },
      "owner_chief",
    );
    assert.equal(q1.hits.length, 1);
    assert.equal(q1.hits[0]?.entry.id, first.id);

    let stats = store.getQueryCacheStats();
    assert.ok(stats !== null);
    assert.equal(stats.hits, 0);
    assert.equal(stats.misses, 1);
    assert.equal(stats.size, 1);

    // Repeat verified query: tier-1 exact hit, and caller mutation cannot poison the cache.
    const q2 = await store.query(
      { callerScope: "owner_chief", query: queryText, namespaces: ["private/chief"] },
      "owner_chief",
    );
    assert.equal(q2.hits[0]?.entry.id, first.id);
    if (q2.hits[0] !== undefined) {
      q2.hits[0].entry.title = "POISONED";
    }
    const q3 = await store.query(
      { callerScope: "owner_chief", query: queryText, namespaces: ["private/chief"] },
      "owner_chief",
    );
    assert.equal(q3.hits[0]?.entry.title, "Alpha Vault Token");

    stats = store.getQueryCacheStats();
    assert.equal(stats?.tier1Hits, 2);
    assert.equal(stats?.hits, 2);

    // Payload-derived scope (no transport-verified scope) never touches the cache.
    const untrusted = await store.query(
      { callerScope: "owner_chief", query: queryText, namespaces: ["private/chief"] },
      undefined,
    );
    assert.equal(untrusted.hits.length, 1);
    stats = store.getQueryCacheStats();
    assert.equal(stats?.hits, 2);
    assert.equal(stats?.misses, 1);

    // A different verified scope is a different bucket: miss, and no chief leakage.
    const qq = await store.query(
      { callerScope: "qq_group:20002", query: queryText, namespaces: ["private/chief"] },
      "qq_group:20002",
    );
    assert.equal(qq.hits.length, 0);
    stats = store.getQueryCacheStats();
    assert.equal(stats?.misses, 2);
    assert.equal(stats?.hits, 2);

    // Writes invalidate the whole cache; the next query recomputes and sees new data.
    const versionBeforeWrite = stats?.version ?? 0;
    const second = await store.upsert(
      {
        namespace: "private/chief",
        kind: "fact",
        title: "Alpha Vault Token Backup",
        content: "alpha vault token backup copy",
        machineId: "test-mac-1",
        importance: 0.8,
      },
      [0, 1, 0, 0],
    );
    stats = store.getQueryCacheStats();
    assert.ok((stats?.version ?? 0) > versionBeforeWrite);
    assert.equal(stats?.size, 0);

    const afterWrite = await store.query(
      { callerScope: "owner_chief", query: queryText, namespaces: ["private/chief"] },
      "owner_chief",
    );
    assert.equal(afterWrite.hits.length, 2);
    const titles = afterWrite.hits.map((hit) => hit.entry.title).sort();
    assert.deepEqual(titles, ["Alpha Vault Token", "Alpha Vault Token Backup"]);

    // Soft delete also invalidates.
    const versionBeforeDelete = store.getQueryCacheStats()?.version ?? 0;
    assert.equal(await store.softDelete(second.id), true);
    assert.ok((store.getQueryCacheStats()?.version ?? 0) > versionBeforeDelete);
    const afterDelete = await store.query(
      { callerScope: "owner_chief", query: queryText, namespaces: ["private/chief"] },
      "owner_chief",
    );
    assert.equal(afterDelete.hits.length, 1);
    assert.equal(afterDelete.hits[0]?.entry.id, first.id);
  } finally {
    await store.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});

test("SqliteMemoryStore query cache can be disabled via config", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "prismux-query-cache-off-"));
  const store = new SqliteMemoryStore({
    dbPath: join(tempRoot, "data", "memory.db"),
    machineId: "test-mac-1",
    embeddingDimensions: 4,
    enableWal: true,
    loadVectorExtension: false,
    queryCache: false,
  });

  try {
    await store.initialize();
    assert.equal(store.getQueryCacheStats(), null);
    await store.upsert(
      {
        namespace: "private/chief",
        kind: "fact",
        title: "Cache Off Entry",
        content: "cache off entry body",
        machineId: "test-mac-1",
        importance: 0.5,
      },
      [1, 0, 0, 0],
    );
    const result = await store.query(
      { callerScope: "owner_chief", query: "cache off entry", namespaces: ["private/chief"] },
      "owner_chief",
    );
    assert.equal(result.hits.length, 1);
    assert.equal(store.getQueryCacheStats(), null);
  } finally {
    await store.close();
    await rm(tempRoot, { recursive: true, force: true });
  }
});
