import { beforeEach, expect, it, vi } from "vitest";
import type { FastifyBaseLogger } from "fastify";
const mocks = vi.hoisted(() => ({ consume: vi.fn(), release: vi.fn() }));
vi.mock("./message-quota.js", () => ({ consumeMessageQuota: mocks.consume, releaseMessageQuota: mocks.release }));
import { withMessageQuota } from "./quota-turn.js";
const usage = { premium: false, freeUsed: 1, freeLimit: 10, freeRemaining: 9 };
const log = { error: vi.fn() } as unknown as FastifyBaseLogger;
beforeEach(() => { vi.resetAllMocks(); mocks.consume.mockResolvedValue(usage); mocks.release.mockResolvedValue(undefined); });
it("keeps the slot only when the reply persistence operation succeeds", async () => {
  expect(await withMessageQuota("owner", log, async () => "saved")).toBe("saved");
  expect(mocks.release).not.toHaveBeenCalled();
});
it.each(["history", "AI", "media", "user message", "assistant message"])("restores the slot on %s failure", async stage => {
  const error = new Error(stage);
  await expect(withMessageQuota("owner", log, async () => { throw error; })).rejects.toBe(error);
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(mocks.release).toHaveBeenCalledWith("owner", usage);
});
it("cleans partial writes in reverse order before restoring quota", async () => {
  const order: number[] = [];
  await expect(withMessageQuota("owner", log, async (_usage, rollback) => {
    rollback(async () => { order.push(1); }); rollback(async () => { order.push(2); });
    throw new Error("failed save");
  })).rejects.toThrow("failed save");
  expect(order).toEqual([2, 1]);
  expect(mocks.release).toHaveBeenCalledTimes(1);
});
it("still refunds quota when cleanup throws synchronously", async () => {
  await expect(withMessageQuota("owner", log, async (_usage, rollback) => {
    rollback(() => { throw new Error("cleanup failed"); }); throw new Error("save failed");
  })).rejects.toThrow("save failed");
  expect(mocks.release).toHaveBeenCalledTimes(1);
});
it("does not refund an unclaimed slot when quota is exhausted", async () => {
  mocks.consume.mockRejectedValue(new Error("limit")); const work = vi.fn();
  await expect(withMessageQuota("owner", log, work)).rejects.toThrow("limit");
  expect(work).not.toHaveBeenCalled(); expect(mocks.release).not.toHaveBeenCalled();
});
