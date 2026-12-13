import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createEmbeddingProviderFromEnv,
  createOpenAiCompatibleEmbeddingProvider,
  parseEmbeddingDimensionsEnv,
  SqliteMemoryStore,
  type EmbeddingProvider,
} from "../index.js";

function fakeFetchReturning(payload: unknown, status = 200): typeof fetch {
  return (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    }) as Response) as typeof fetch;
}

test("OpenAI-compatible provider posts embeddings and reorders by index", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return {
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          { index: 1, embedding: [0, 1, 0, 0] },
          { index: 0, embedding: [1, 0, 0, 0] },
        ],
      }),
    } as Response;
  }) as typeof fetch;

  const provider = createOpenAiCompatibleEmbeddingProvider({
    baseUrl: "https://embed.example/v1/",
    apiKey: "sk-test",
    model: "embed-model",
    dimensions: 4,
    fetchFn,
  });
  const vectors = await provider.embed(["cats", "stocks"]);
  assert.deepEqual(
    vectors.map((vector) => [...vector]),
    [
      [1, 0, 0, 0],
      [0, 1, 0, 0],
    ],
  );
  assert.equal(calls[0]?.url, "https://embed.example/v1/embeddings");
  const headers = (calls[0]?.init.headers ?? {}) as Record<string, string>;
  assert.equal(headers["authorization"], "Bearer sk-test");
  const body = JSON.parse(String(calls[0]?.init.body)) as {
    model: string;
    input: string[];
    dimensions: number;
  };
  assert.equal(body.model, "embed-model");
  assert.deepEqual(body.input, ["cats", "stocks"]);
  assert.equal(body.dimensions, 4);
});

test("OpenAI-compatible provider rejects HTTP and malformed responses", async () => {
  const httpFail = createOpenAiCompatibleEmbeddingProvider({
    baseUrl: "https://embed.example/v1",
    model: "embed-model",
    fetchFn: fakeFetchReturning({}, 500),
  });
  await assert.rejects(() => httpFail.embed(["x"]), /HTTP 500/);

  const short = createOpenAiCompatibleEmbeddingProvider({
    baseUrl: "https://embed.example/v1",
    model: "embed-model",
    fetchFn: fakeFetchReturning({ data: [{ index: 0, embedding: [1, 0] }] }),
  });
  await assert.rejects(() => short.embed(["x", "y"]), /returned 1 vectors for 2 inputs/);

  const nonFinite = createOpenAiCompatibleEmbeddingProvider({
    baseUrl: "https://embed.example/v1",
    model: "embed-model",
    fetchFn: fakeFetchReturning({ data: [{ index: 0, embedding: [1, "bad"] }] }),
  });
  await assert.rejects(() => nonFinite.embed(["x"]), /non-finite/);
});

test("embedding provider env resolution stays disabled unless base URL and model are set", async () => {
  assert.equal(createEmbeddingProviderFromEnv({}), undefined);
  assert.equal(
    createEmbeddingProviderFromEnv({ PRISMUX_EMBEDDING_BASE_URL: "https://x/v1" }),
    undefined,
  );
  assert.equal(parseEmbeddingDimensionsEnv({}), undefined);
  assert.throws(
    () => parseEmbeddingDimensionsEnv({ PRISMUX_EMBEDDING_DIMENSIONS: "abc" }),
    RangeError,
  );

  const provider = createEmbeddingProviderFromEnv(
    {
      PRISMUX_EMBEDDING_BASE_URL: "https://embed.example/v1",
      PRISMUX_EMBEDDING_MODEL: "embed-model",
      PRISMUX_EMBEDDING_DIMENSIONS: "4",
    },
    fakeFetchReturning({ data: [{ index: 0, embedding: [0.5, 0.5, 0, 0] }] }),
  );
  assert.ok(provider !== undefined);
  const vectors = await provider.embed(["hello"]);
  assert.deepEqual([...vectors[0]!], [0.5, 0.5, 0, 0]);
});

test("store generates vectors on upsert/recall when a provider is configured, degrading honestly otherwise", async () => {
  const stubProvider: EmbeddingProvider = {
    async embed(texts) {
      return texts.map((text) =>
        text.includes("quokka") || text.includes("marsupial")
          ? Float32Array.from([1, 0, 0, 0])
          : Float32Array.from([0, 1, 0, 0]),
      );
    },
  };
  const store = new SqliteMemoryStore({
    dbPath: ":memory:",
    machineId: "embedding-test",
    embeddingDimensions: 4,
    enableWal: false,
    embeddingProvider: stubProvider,
  });
  try {
    await store.initialize();
    assert.equal(store.isVectorSearchEnabled(), true);
    await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "Quokka Notes",
      content: "quokka habitat notes from the island sanctuary survey",
      machineId: "embedding-test",
    });
    await store.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "Market Notes",
      content: "quarterly earnings and bond yields digest",
      machineId: "embedding-test",
    });

    const hybrid = await store.query(
      { callerScope: "owner_chief", query: "marsupial wildlife", mode: "hybrid", limit: 5 },
      "owner_chief",
    );
    assert.equal(hybrid.degradedToFtsOnly, false);
    assert.ok(
      hybrid.hits.some((hit) => hit.entry.title === "Quokka Notes"),
      "expected provider-generated vector recall to surface the quokka entry",
    );
  } finally {
    await store.close();
  }

  const throwingStore = new SqliteMemoryStore({
    dbPath: ":memory:",
    machineId: "embedding-test",
    embeddingDimensions: 4,
    enableWal: false,
    embeddingProvider: {
      async embed() {
        throw new Error("provider unreachable");
      },
    },
  });
  try {
    await throwingStore.initialize();
    await throwingStore.upsert({
      namespace: "private/chief",
      kind: "fact",
      title: "Resilient Entry",
      content: "quokka habitat notes survive provider failure",
      machineId: "embedding-test",
    });
    const ftsOnly = await throwingStore.query(
      { callerScope: "owner_chief", query: "quokka habitat", mode: "hybrid", limit: 5 },
      "owner_chief",
    );
    assert.equal(ftsOnly.degradedToFtsOnly, true);
    assert.ok(ftsOnly.hits.some((hit) => hit.entry.title === "Resilient Entry"));
  } finally {
    await throwingStore.close();
  }
});
