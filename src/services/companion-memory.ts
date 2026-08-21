import mongoose from "mongoose";

import { env } from "../config/index.js";
import { MemoryModel, type MemoryKind } from "../models/memory.model.js";
import { createEmbedding, getEmbeddingProviderHealth } from "./embeddings.js";

type MemoryCandidate = {
  content: string;
  kind: MemoryKind;
  importance: number;
};

export type CompanionMemory = {
  content: string;
  kind: MemoryKind;
  importance: number;
  score: number;
};

type MemoryWithEmbedding = {
  content: string;
  kind: MemoryKind;
  importance: number;
  embedding?: number[];
  createdAt: Date;
};

type VectorSearchResult = {
  content: string;
  kind: MemoryKind;
  importance: number;
  score?: number;
};

export type MemoryHealth = {
  enabled: boolean;
  searchMode: string;
  vectorIndexName: string;
  topK: number;
  similarityThreshold: number;
  embeddingsConfigured: boolean;
};

export function getMemoryHealth(): MemoryHealth {
  return {
    enabled: env.MEMORY_ENABLED,
    searchMode: env.MEMORY_SEARCH_MODE,
    vectorIndexName: env.MEMORY_VECTOR_INDEX_NAME,
    topK: env.TOP_K_MEMORIES,
    similarityThreshold: env.MEMORY_SIMILARITY_THRESHOLD,
    embeddingsConfigured: getEmbeddingProviderHealth().configured
  };
}

export async function getRelevantMemories(
  userId: string,
  companionId: string,
  query: string
): Promise<CompanionMemory[]> {
  if (!env.MEMORY_ENABLED) return [];

  const queryEmbedding = await createEmbedding(query);
  if (!queryEmbedding) return [];

  if (env.MEMORY_SEARCH_MODE === "mongodb-vector") {
    const vectorResults = await searchWithMongoVector(userId, companionId, queryEmbedding).catch(
      () => null
    );
    if (vectorResults) return vectorResults;
  }

  return searchLocally(userId, companionId, queryEmbedding);
}

export async function rememberConversationTurn(input: {
  userId: string;
  conversationId: string;
  sourceMessageId: string;
  companionId: string;
  userContent: string;
}): Promise<void> {
  if (!env.MEMORY_ENABLED) return;

  const candidates = extractMemoryCandidates(input.userContent);
  if (candidates.length === 0) return;

  await Promise.all(
    candidates.map(async (candidate) => {
      const embedding = await createEmbedding(candidate.content);
      if (!embedding) return;

      await MemoryModel.updateOne(
        {
          userId: toObjectId(input.userId),
          companionId: input.companionId,
          content: candidate.content
        },
        {
          $set: {
            conversationId: toObjectId(input.conversationId),
            sourceMessageId: toObjectId(input.sourceMessageId),
            kind: candidate.kind,
            importance: candidate.importance,
            embedding,
            metadata: {
              source: "chat",
              embeddingProvider: env.EMBEDDING_PROVIDER,
              embeddingModel: env.EMBEDDING_MODEL
            }
          }
        },
        { upsert: true }
      );
    })
  );
}

export function formatMemoriesForPrompt(memories: CompanionMemory[]): string {
  if (memories.length === 0) return "";

  const formatted = memories
    .map((memory) => `- ${memory.content}`)
    .join("\n");

  return [
    "Relevant long-term memories about the user:",
    formatted,
    "Use these memories naturally only when they help. Do not mention that you retrieved memories."
  ].join("\n");
}

async function searchWithMongoVector(
  userId: string,
  companionId: string,
  queryEmbedding: number[]
): Promise<CompanionMemory[]> {
  const pipeline: mongoose.PipelineStage[] = [
    {
      $vectorSearch: {
        index: env.MEMORY_VECTOR_INDEX_NAME,
        path: "embedding",
        queryVector: queryEmbedding,
        numCandidates: env.MEMORY_VECTOR_NUM_CANDIDATES,
        limit: env.TOP_K_MEMORIES,
        filter: {
          userId: toObjectId(userId),
          companionId
        }
      }
    },
    {
      $project: {
        _id: 0,
        content: 1,
        kind: 1,
        importance: 1,
        score: { $meta: "vectorSearchScore" }
      }
    }
  ];

  const results = await MemoryModel.aggregate<VectorSearchResult>(pipeline);
  return results
    .map((memory) => ({
      content: memory.content,
      kind: memory.kind,
      importance: memory.importance,
      score: memory.score ?? 0
    }))
    .filter((memory) => memory.score >= env.MEMORY_SIMILARITY_THRESHOLD);
}

async function searchLocally(
  userId: string,
  companionId: string,
  queryEmbedding: number[]
): Promise<CompanionMemory[]> {
  const memories = await MemoryModel.find({
    userId: toObjectId(userId),
    companionId,
    embedding: { $exists: true }
  })
    .select("+embedding content kind importance createdAt")
    .sort({ updatedAt: -1 })
    .limit(env.MEMORY_MAX_LOCAL_CANDIDATES)
    .lean<MemoryWithEmbedding[]>();

  return memories
    .map((memory) => ({
      content: memory.content,
      kind: memory.kind,
      importance: memory.importance,
      score: memory.embedding ? cosineSimilarity(queryEmbedding, memory.embedding) : 0
    }))
    .filter((memory) => memory.score >= env.MEMORY_SIMILARITY_THRESHOLD)
    .sort((left, right) => right.score - left.score || right.importance - left.importance)
    .slice(0, env.TOP_K_MEMORIES);
}

function extractMemoryCandidates(content: string): MemoryCandidate[] {
  const normalized = normalizeContent(content);
  if (normalized.length < env.MEMORY_MIN_CONTENT_LENGTH) return [];

  const parts = normalized
    .split(/[\n.!?]+/)
    .map((part) => part.trim())
    .filter(Boolean);

  const sentences = parts.length > 0 ? parts : [normalized];

  return sentences
    .filter(isWorthRemembering)
    .slice(0, 3)
    .map((sentence) => ({
      content: `User shared: ${truncate(sentence, 260)}`,
      kind: inferMemoryKind(sentence),
      importance: inferImportance(sentence)
    }));
}

function isWorthRemembering(value: string): boolean {
  const lower = value.toLowerCase();
  const memorySignals = [
    "remember",
    "my name",
    "call me",
    "i am",
    "i'm",
    "i feel",
    "i felt",
    "i like",
    "i love",
    "i hate",
    "i miss",
    "i prefer",
    "favorite",
    "favourite",
    "birthday",
    "job",
    "work",
    "college",
    "school",
    "exam",
    "interview",
    "family",
    "mother",
    "father",
    "friend",
    "girlfriend",
    "boyfriend",
    "sad",
    "happy",
    "lonely",
    "stressed",
    "anxious"
  ];

  return memorySignals.some((signal) => lower.includes(signal)) || lower.length >= 90;
}

function inferMemoryKind(value: string): MemoryKind {
  const lower = value.toLowerCase();
  if (
    lower.includes("i like") ||
    lower.includes("i love") ||
    lower.includes("i hate") ||
    lower.includes("favorite") ||
    lower.includes("favourite") ||
    lower.includes("prefer")
  ) {
    return "preference";
  }
  if (lower.includes("my name") || lower.includes("call me") || lower.includes("i am")) {
    return "identity";
  }
  if (
    lower.includes("i feel") ||
    lower.includes("i felt") ||
    lower.includes("sad") ||
    lower.includes("happy") ||
    lower.includes("lonely") ||
    lower.includes("stressed") ||
    lower.includes("anxious")
  ) {
    return "emotion";
  }
  if (
    lower.includes("mother") ||
    lower.includes("father") ||
    lower.includes("friend") ||
    lower.includes("girlfriend") ||
    lower.includes("boyfriend")
  ) {
    return "relationship";
  }
  if (
    lower.includes("birthday") ||
    lower.includes("job") ||
    lower.includes("work") ||
    lower.includes("college") ||
    lower.includes("school") ||
    lower.includes("exam") ||
    lower.includes("interview")
  ) {
    return "life_event";
  }
  return "general";
}

function inferImportance(value: string): number {
  const lower = value.toLowerCase();
  const highImportanceSignals = ["remember", "birthday", "interview", "exam", "lonely", "sad"];
  const mediumImportanceSignals = ["job", "work", "family", "friend", "love", "miss"];

  if (highImportanceSignals.some((signal) => lower.includes(signal))) return 5;
  if (mediumImportanceSignals.some((signal) => lower.includes(signal))) return 4;
  return 3;
}

function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;

  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;

  for (let index = 0; index < left.length; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    dot += leftValue * rightValue;
    leftMagnitude += leftValue * leftValue;
    rightMagnitude += rightValue * rightValue;
  }

  if (leftMagnitude === 0 || rightMagnitude === 0) return 0;
  return dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
}

function normalizeContent(content: string): string {
  return content.replace(/\s+/g, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 3).trim()}...`;
}

function toObjectId(value: string): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId(value);
}
