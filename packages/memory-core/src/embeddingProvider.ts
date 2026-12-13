// Built-in embedding generation for the memory engine (optional, degradable).
// Without a configured provider the store stays FTS-only and says so in query
// results; with one, upserts/queries generate vectors via an OpenAI-compatible
// `/embeddings` endpoint. Vector validation (dimension/finiteness) is the
// store's job; this module only transports and shape-checks provider output.

export interface EmbeddingProvider {
  embed(texts: readonly string[]): Promise<Float32Array[]>;
}

export interface OpenAiCompatibleEmbeddingProviderOptions {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly model: string;
  readonly dimensions?: number;
  readonly timeoutMs?: number;
  readonly fetchFn?: typeof fetch;
}

const DEFAULT_EMBEDDING_TIMEOUT_MS = 15_000;

function toFiniteVector(value: unknown): Float32Array {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("Embedding provider returned a missing or empty embedding vector.");
  }
  const vector = Float32Array.from(value as number[]);
  for (let i = 0; i < vector.length; i += 1) {
    if (!Number.isFinite(vector[i])) {
      throw new Error(`Embedding provider returned a non-finite value at index ${i}.`);
    }
  }
  return vector;
}

export function createOpenAiCompatibleEmbeddingProvider(
  options: OpenAiCompatibleEmbeddingProviderOptions,
): EmbeddingProvider {
  const baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
  const model = options.model.trim();
  if (!/^https?:\/\//i.test(baseUrl)) {
    throw new TypeError(`Embedding baseUrl must be an http(s) URL: "${options.baseUrl}"`);
  }
  if (model.length === 0) {
    throw new TypeError("Embedding model must be a non-empty string.");
  }
  if (
    options.dimensions !== undefined &&
    (!Number.isInteger(options.dimensions) || options.dimensions <= 0)
  ) {
    throw new RangeError(`Invalid embedding dimensions: ${options.dimensions}.`);
  }
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_EMBEDDING_TIMEOUT_MS;

  return {
    async embed(texts: readonly string[]): Promise<Float32Array[]> {
      if (texts.length === 0) return [];
      const response = await fetchFn(`${baseUrl}/embeddings`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          input: [...texts],
          ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`Embedding provider request failed: HTTP ${response.status}.`);
      }
      const payload = (await response.json()) as {
        data?: Array<{ index?: unknown; embedding?: unknown }>;
      };
      const data = payload.data;
      if (!Array.isArray(data) || data.length !== texts.length) {
        throw new Error(
          `Embedding provider returned ${Array.isArray(data) ? data.length : "no"} vectors for ${texts.length} inputs.`,
        );
      }
      const vectors: Array<Float32Array | undefined> = texts.map(() => undefined);
      data.forEach((entry, position) => {
        const index =
          typeof entry?.index === "number" && Number.isInteger(entry.index)
            ? entry.index
            : position;
        if (index < 0 || index >= texts.length) {
          throw new Error(`Embedding provider returned out-of-range index ${index}.`);
        }
        vectors[index] = toFiniteVector(entry?.embedding);
      });
      if (vectors.some((vector) => vector === undefined)) {
        throw new Error("Embedding provider returned incomplete vectors.");
      }
      return vectors as Float32Array[];
    },
  };
}

export function parseEmbeddingDimensionsEnv(
  env: Record<string, string | undefined>,
): number | undefined {
  const raw = env.PRISMUX_EMBEDDING_DIMENSIONS?.trim();
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new RangeError(`Invalid PRISMUX_EMBEDDING_DIMENSIONS: "${raw}".`);
  }
  return parsed;
}

// Returns undefined (honest FTS-only degradation) unless both base URL and model are set.
export function createEmbeddingProviderFromEnv(
  env: Record<string, string | undefined>,
  fetchFn?: typeof fetch,
): EmbeddingProvider | undefined {
  const baseUrl = env.PRISMUX_EMBEDDING_BASE_URL?.trim();
  const model = env.PRISMUX_EMBEDDING_MODEL?.trim();
  if (!baseUrl || !model) return undefined;
  const apiKey = env.PRISMUX_EMBEDDING_API_KEY?.trim() || undefined;
  const dimensions = parseEmbeddingDimensionsEnv(env);
  return createOpenAiCompatibleEmbeddingProvider({
    baseUrl,
    model,
    ...(apiKey ? { apiKey } : {}),
    ...(dimensions !== undefined ? { dimensions } : {}),
    ...(fetchFn ? { fetchFn } : {}),
  });
}
