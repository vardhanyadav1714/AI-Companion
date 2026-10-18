import { describe, expect, it } from "vitest";

process.env.MONGODB_URI ??= "mongodb://localhost:27017/eva_test";
process.env.MONGODB_DATABASE ??= "eva_test";
process.env.JWT_SECRET ??= "test-secret-that-is-long-enough";

const { memorySearchAgentIds, SHARED_MEMORY_AGENT_ID } = await import("./companion-memory.js");
const { selectPromptMemories } = await import("./companion-memory.js");
const { extractMemoryCandidates } = await import("./companion-memory.js");
const { env } = await import("../config/index.js");

describe("companion memory scope", () => {
  it.each([
    "My name is Aman and I live in Delhi.", "मेरा नाम अमन है और मैं दिल्ली में रहता हूँ।",
    "என் பெயர் அமன். நான் சென்னையில் வசிக்கிறேன்.", "mera naam Aman hai aur main Delhi mein rehta hoon",
    "నా పేరు అమన్", "আমার নাম অমন", "મારું નામ અમન છે", "माझे नाव अमन आहे",
    "ನನ್ನ ಹೆಸರು ಅಮನ್", "എന്റെ പേര് അമൻ", "ਮੇਰਾ ਨਾਮ ਅਮਨ ਹੈ", "میرا نام امن ہے"
  ])("captures a short regional identity fact: %s", content => {
    expect(extractMemoryCandidates(content).length).toBeGreaterThan(0);
  });
  it.each(["My password is never-save-this-secret", "याद रख मेरा पासवर्ड secret है", "I am using OTP 123456", "hello how are you", "बस बात करते हैं"])("does not remember credentials or short small talk: %s", content => {
    expect(extractMemoryCandidates(content)).toEqual([]);
  });
  it("keeps fact extraction bounded", () => {
    expect(extractMemoryCandidates("My name is Aman. I like books. I like films. My job is teaching.")).toHaveLength(3);
  });
  it("does not apply a lexical threshold to semantic retrieval scores", () => {
    const semantic = (content: string, score: number) => ({ content, score, source: "semantic" as const, kind: "general" as const, importance: 3 });
    expect(selectPromptMemories([semantic("Relevant semantic fact", 0.61), semantic("Below semantic floor", 0.1),
      { content: "Weak lexical match", score: 0.61, kind: "general", importance: 3 }]).map(memory => memory.content)).toEqual(["Relevant semantic fact"]);
  });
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
