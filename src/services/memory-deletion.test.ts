import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
const deleted = vi.hoisted(() => vi.fn());
vi.mock("../models/memory.model.js", () => ({ MemoryModel: { deleteMany: deleted } }));
import type * as CompanionMemory from "./companion-memory.js";
let memory: typeof CompanionMemory;
const fetchMock = vi.fn();
beforeAll(async () => {
  Object.assign(process.env, { JWT_SECRET: "memory-deletion-test-secret-long-enough", MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", MEMORY_ENABLED: "true", MEMORY_SERVICE_ENABLED: "true", MEMORY_SERVICE_URL: "https://memory.example.invalid", MEMORY_SERVICE_API_KEY: "isolated-test-key" });
  memory = await import("./companion-memory.js");
});
beforeEach(() => { vi.clearAllMocks(); deleted.mockResolvedValue({ deletedCount: 250 }); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => vi.unstubAllGlobals());
it("deletes more than one listing batch and confirms every user scope is empty", async () => {
  const remaining = new Set(Array.from({ length: 250 }, (_, i) => `memory-${i}`));
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    if (init.method === "POST") return Response.json({ success: true });
    if (init.method === "DELETE") remaining.delete(decodeURIComponent(url.split("/").at(-1)!));
    return Response.json(init.method === "DELETE" ? { success: true } : { success: true, memories: new URL(url).searchParams.get("agentId") === memory.SHARED_MEMORY_AGENT_ID ? [...remaining].slice(0, 200).map(id => ({ id })) : [] });
  });
  const result = await memory.deleteMemoriesForUser("507f1f77bcf86cd799439011", ["eva", "riya"]);
  expect(result.external).toEqual({ attempted: true, deleted: 250, failed: 0 });
  expect(remaining.size).toBe(0);
  expect(deleted).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls.filter(([, init]) => init.method === "GET")).toHaveLength(5);
});
it("does not claim successful deletion or remove local memories after external failure", async () => {
  fetchMock.mockResolvedValue(new Response("unavailable", { status: 503 }));
  expect((await memory.deleteMemoriesForUser("507f1f77bcf86cd799439011", ["eva"])).external.failed).toBeGreaterThan(0);
  expect(deleted).not.toHaveBeenCalled();
});
