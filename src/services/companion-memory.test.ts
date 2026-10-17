import { describe, expect, it } from "vitest";

process.env.MONGODB_URI ??= "mongodb://localhost:27017/eva_test";
process.env.MONGODB_DATABASE ??= "eva_test";
process.env.JWT_SECRET ??= "test-secret-that-is-long-enough";

const { memorySearchAgentIds, SHARED_MEMORY_AGENT_ID } = await import("./companion-memory.js");
const { selectPromptMemories } = await import("./companion-memory.js");
const { env } = await import("../config/index.js");

describe("companion memory scope", () => {
  it("filters low-confidence memories, deduplicates, and respects the prompt budget", () => {
    const original = env.AI_MEMORY_MAX_CHARACTERS;
    env.AI_MEMORY_MAX_CHARACTERS = 200;
    try {
      const memory = (content: string, score: number) => ({ content, score, kind: "general" as const, importance: 3 });
      const selected = selectPromptMemories([memory("low relevance", 0), memory("x".repeat(180), 0.95),
        memory("x".repeat(180), 0.8), memory("y".repeat(180), 0.9)]);
      expect(selected).toHaveLength(1);
      expect(selected[0]?.score).toBe(0.95);
    } finally { env.AI_MEMORY_MAX_CHARACTERS = original; }
  });
  it("searches shared user memories before legacy companion-specific memories", () => {
    expect(memorySearchAgentIds("riya")).toEqual([SHARED_MEMORY_AGENT_ID, "riya", "eva"]);
  });

  it("does not duplicate the default Eva legacy namespace", () => {
    expect(memorySearchAgentIds("eva")).toEqual([SHARED_MEMORY_AGENT_ID, "eva"]);
  });
});
