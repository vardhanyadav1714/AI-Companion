import { describe, expect, it } from "vitest";

process.env.MONGODB_URI ??= "mongodb://localhost:27017/eva_test";
process.env.MONGODB_DATABASE ??= "eva_test";
process.env.JWT_SECRET ??= "test-secret-that-is-long-enough";

const { memorySearchAgentIds, SHARED_MEMORY_AGENT_ID } = await import("./companion-memory.js");

describe("companion memory scope", () => {
  it("searches shared user memories before legacy companion-specific memories", () => {
    expect(memorySearchAgentIds("riya")).toEqual([SHARED_MEMORY_AGENT_ID, "riya", "eva"]);
  });

  it("does not duplicate the default Eva legacy namespace", () => {
    expect(memorySearchAgentIds("eva")).toEqual([SHARED_MEMORY_AGENT_ID, "eva"]);
  });
});
