import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type * as quotaModule from "./message-quota.js";
import type { env as Env } from "../config/index.js";
const fairUseMocks = vi.hoisted(() => ({ reserve: vi.fn(), release: vi.fn() }));
vi.mock("./fair-use.js", () => ({ fairUsePolicy: () => ({ dailyMessages: 200 }),
  reservePremiumMessage: fairUseMocks.reserve, releasePremiumMessage: fairUseMocks.release }));

const mocks = vi.hoisted(() => ({ update: vi.fn(), claim: vi.fn(), claimResult: vi.fn(), find: vi.fn(), entitlement: vi.fn() }));
vi.mock("../models/user.model.js", () => ({
  UserModel: { updateOne: mocks.update, findOneAndUpdate: mocks.claim, findById: () => ({ select: () => ({ lean: mocks.find }) }) }
}));
vi.mock("./subscriptions-client.js", () => ({
  subscriptionsServiceEnabled: () => true, subscriptionRequest: mocks.entitlement
}));

let quota: typeof quotaModule;
let env: typeof Env;
beforeAll(async () => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";
  quota = await import("./message-quota.js");
  ({ env } = await import("../config/index.js"));
});
beforeEach(() => {
  vi.resetAllMocks();
  fairUseMocks.reserve.mockResolvedValue("2026-10-17");
  fairUseMocks.release.mockResolvedValue(undefined);
  env.MESSAGE_LIMIT_ENABLED = true;
  mocks.entitlement.mockResolvedValue({ active: false });
  mocks.find.mockResolvedValue({ dateOfBirth: new Date("2000-01-01") });
  mocks.update.mockResolvedValue({ modifiedCount: 1 });
  mocks.claim.mockReturnValue({ lean: mocks.claimResult });
  mocks.claimResult.mockResolvedValue({ freeMessagesUsed: 1 });
});

it("treats a legacy missing counter as zero in the quota display", async () => {
  await expect(quota.getQuotaOverview("user-1")).resolves.toMatchObject({ freeUsed: 0, freeRemaining: 10 });
});

it("claims with the same null-safe counter in the condition and atomic increment", async () => {
  mocks.find.mockResolvedValueOnce({ dateOfBirth: new Date("2000-01-01") }).mockResolvedValueOnce({ freeMessagesUsed: 1 });
  await expect(quota.consumeMessageQuota("user-1")).resolves.toMatchObject({ freeUsed: 1, freeRemaining: 9 });
  expect(mocks.claim).toHaveBeenCalledWith(
    { _id: "user-1", $expr: { $lt: [{ $ifNull: ["$freeMessagesUsed", 0] }, 10] } },
    [{ $set: { freeMessagesUsed: { $add: [{ $ifNull: ["$freeMessagesUsed", 0] }, 1] } } }],
    { new: true, projection: { freeMessagesUsed: 1 } }
  );
});

it("still rejects a claim when the database quota condition is not met", async () => {
  mocks.claimResult.mockResolvedValue(null);
  await expect(quota.consumeMessageQuota("user-1")).rejects.toMatchObject({ code: "MESSAGE_LIMIT_REACHED", statusCode: 402 });
});

it("does not consume or refund free quota for premium users", async () => {
  mocks.entitlement.mockResolvedValue({ active: true });
  const usage = await quota.consumeMessageQuota("user-1");
  await quota.releaseMessageQuota("user-1", usage);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(fairUseMocks.reserve).toHaveBeenCalledWith("user-1");
  expect(fairUseMocks.release).toHaveBeenCalledWith("user-1", "2026-10-17");
});

it("rejects exhausted premium fair use without consuming a free message", async () => {
  mocks.entitlement.mockResolvedValue({ active: true });
  fairUseMocks.reserve.mockRejectedValueOnce(new Error("Daily fair use exhausted"));
  await expect(quota.consumeMessageQuota("user-1")).rejects.toThrow("Daily fair use exhausted");
  expect(mocks.claim).not.toHaveBeenCalled();
});

it("does not consume free quota while a paid renewal cannot be verified", async () => {
  const unavailable = Object.assign(new Error("Paid membership verification is temporarily unavailable"), { statusCode: 503 });
  mocks.entitlement.mockRejectedValueOnce(unavailable);
  await expect(quota.consumeMessageQuota("user-1")).rejects.toBe(unavailable);
  expect(mocks.claim).not.toHaveBeenCalled();
  expect(fairUseMocks.reserve).not.toHaveBeenCalled();
});

it("only decrements a positive counter when refunding a failed free reply", async () => {
  await quota.releaseMessageQuota("user-1", { premium: false, freeUsed: 1, freeLimit: 10, freeRemaining: 9 });
  expect(mocks.update).toHaveBeenCalledWith({ _id: "user-1", freeMessagesUsed: { $gt: 0 } }, { $inc: { freeMessagesUsed: -1 } });
});

it("allows chat without charging quota or checking billing when limits are disabled", async () => {
  env.MESSAGE_LIMIT_ENABLED = false;
  mocks.find.mockResolvedValue({ freeMessagesUsed: 10, dateOfBirth: new Date("2000-01-01") });
  const usage = await quota.consumeMessageQuota("user-1");
  expect(usage).toMatchObject({ premium: false, freeRemaining: null });
  await quota.releaseMessageQuota("user-1", usage);
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.entitlement).not.toHaveBeenCalled();
});

it("hides the quota countdown for non-premium users when limits are disabled", async () => {
  env.MESSAGE_LIMIT_ENABLED = false;
  mocks.find.mockResolvedValue({ freeMessagesUsed: 10 });
  await expect(quota.getQuotaOverview("user-1")).resolves.toMatchObject({ premium: false, freeUsed: 10, freeRemaining: null });
});

it("keeps the age restriction even when message limits are disabled", async () => {
  env.MESSAGE_LIMIT_ENABLED = false;
  mocks.find.mockResolvedValue({ dateOfBirth: new Date() });
  await expect(quota.consumeMessageQuota("user-1")).rejects.toMatchObject({ code: "AGE_RESTRICTED" });
  expect(mocks.update).not.toHaveBeenCalled();
});

it("rejects chat before birthday onboarding has been completed", async () => {
  mocks.find.mockResolvedValue({});
  await expect(quota.consumeMessageQuota("user-1")).rejects.toMatchObject({ code: "ONBOARDING_REQUIRED", statusCode: 403 });
  expect(mocks.claim).not.toHaveBeenCalled();
});

it("allows the tenth free message and reports zero remaining", async () => {
  mocks.claimResult.mockResolvedValue({ freeMessagesUsed: 10 });
  await expect(quota.consumeMessageQuota("user-1")).resolves.toMatchObject({ premium: false, freeUsed: 10, freeRemaining: 0 });
});

it("rejects the next message without sending an AI fallback", async () => {
  mocks.claimResult.mockResolvedValue(null);
  await expect(quota.consumeMessageQuota("user-1")).rejects.toMatchObject({ code: "MESSAGE_LIMIT_REACHED", statusCode: 402 });
  expect(mocks.claim).toHaveBeenCalledTimes(1);
});
