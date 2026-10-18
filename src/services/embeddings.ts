import { env } from "../config/index.js";

const LOCAL_HASH_PROVIDER = "local-hash";
const LOCAL_HASH_MODEL = "local-hash-v1";
const LOCAL_HASH_DIMENSIONS = 384;
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "but",
  "for",
  "from",
  "have",
  "i",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "so",
  "that",
  "the",
  "this",
  "to",
  "was",
  "we",
  "with",
  "you"
]);

type EmbeddingResponse = {
  data?: Array<{
    embedding?: number[];
  }>;
};

export type EmbeddingProviderHealth = {
  configured: boolean;
  provider: string;
  baseUrlHost: string;
  model: string;
};

export function getEmbeddingProviderHealth(): EmbeddingProviderHealth {
  const provider = normalizeProvider(env.EMBEDDING_PROVIDER);
  if (provider === LOCAL_HASH_PROVIDER) {
    return {
      configured: true,
      provider,
      baseUrlHost: "local",
      model: env.EMBEDDING_MODEL.trim() || LOCAL_HASH_MODEL
    };
  }

  const baseUrl = env.EMBEDDING_API_BASE_URL.trim();
  const model = env.EMBEDDING_MODEL.trim();

  return {
    configured: Boolean(baseUrl && env.EMBEDDING_API_KEY.trim() && model),
    provider: provider || "openai-compatible",
    baseUrlHost: getUrlHost(baseUrl),
    model
  };
}

export async function createEmbedding(input: string): Promise<number[] | null> {
  if (normalizeProvider(env.EMBEDDING_PROVIDER) === LOCAL_HASH_PROVIDER) {
    return createLocalHashEmbedding(input);
  }

  const baseUrl = env.EMBEDDING_API_BASE_URL.trim().replace(/\/$/, "");
  const apiKey = env.EMBEDDING_API_KEY.trim();
  const model = env.EMBEDDING_MODEL.trim();

  if (!baseUrl || !apiKey || !model) {
    return null;
  }

  const response = await fetch(`${baseUrl}/embeddings`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      input
    }),
    signal: AbortSignal.timeout(10_000)
  }).catch(() => null);

  if (!response?.ok) {
    return null;
  }

  const payload = (await response.json()) as EmbeddingResponse;
  const embedding = payload.data?.[0]?.embedding;
  return Array.isArray(embedding) && embedding.length > 0 ? embedding : null;
}

function createLocalHashEmbedding(input: string): number[] {
  const vector = Array.from({ length: LOCAL_HASH_DIMENSIONS }, () => 0);
  const terms = buildTerms(input);

  for (const term of terms) {
    const index = positiveHash(term) % LOCAL_HASH_DIMENSIONS;
    vector[index] = (vector[index] ?? 0) + (term.startsWith("tri:") ? 0.35 : 1);
  }

  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  return magnitude > 0 ? vector.map((value) => value / magnitude) : vector;
}

function buildTerms(input: string): string[] {
  const tokens = input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .split(" ")
    .map((token) => token.trim())
    .filter((token) => token.length > 1 && !STOP_WORDS.has(token));

  const terms: string[] = [];
  for (const token of tokens) {
    terms.push(`tok:${token}`);
    if (token.length >= 5) {
      for (let index = 0; index <= token.length - 3; index += 1) {
        terms.push(`tri:${token.slice(index, index + 3)}`);
      }
    }
  }
  return terms;
}

function positiveHash(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalizeProvider(value: string): string {
  const provider = value.trim().toLowerCase();
  return provider === "local" ? LOCAL_HASH_PROVIDER : provider;
}

function getUrlHost(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).host;
  } catch {
    return "";
  }
}
