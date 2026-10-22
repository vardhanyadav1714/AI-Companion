import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SubscriptionModel } from "../models/subscription.model.js";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import type * as FairUse from "./fair-use.js";
import type { env as Env } from "../config/index.js";
import type * as VoicePolicy from "./voice-policy.js";
import type { UserModel as Users } from "../models/user.model.js";

let server: MongoMemoryServer;
let policy: typeof FairUse;
let env: typeof Env;
let voice: typeof VoicePolicy;
let users: typeof Users;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  Object.assign(process.env, { JWT_SECRET: "fair-use-isolated-test-secret-long-enough", MONGODB_URI: server.getUri(), MONGODB_DATABASE: "fair_use_test" });
  ({ env } = await import("../config/index.js"));
  policy = await import("./fair-use.js");
  voice = await import("./voice-policy.js");
  ({ UserModel: users } = await import("../models/user.model.js"));
  await mongoose.connect(server.getUri(), { dbName: "fair_use_test" });
}, 120000);
beforeEach(async () => {
  await mongoose.connection.db!.collection("securitycounters").deleteMany({});
  await users.deleteMany({});
  await SubscriptionModel.deleteMany({});
  env.PREMIUM_DAILY_MESSAGE_LIMIT = 3;
  env.TTS_DAILY_CHARACTERS_FREE = 4;
  env.TTS_BILLING_PERIOD_CHARACTERS_PREMIUM = 8;
});
it("enforces the actual 100-message daily plan atomically", async () => {
  env.PREMIUM_DAILY_MESSAGE_LIMIT = 100;
  const results = await Promise.allSettled(Array.from({ length: 105 }, () => policy.reservePremiumMessage("owner")));
  expect(results.filter(value => value.status === "fulfilled")).toHaveLength(100);
});
it("allows one lifetime free voice note even under concurrent requests", async () => {
  const user = await users.create({ email: "free-voice@example.invalid", name: "Test" });
  const id = user._id.toString();
  // Legacy users without a voice counter also start at zero.
  await users.updateOne({ _id: id }, { $unset: { freeVoiceNotesUsed: 1 } });
  const attempts = await Promise.allSettled(Array.from({ length: 8 }, () => voice.reserveVoiceAllowance(id, false, 10)));
  expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect((await users.findById(id).lean())?.freeVoiceNotesUsed).toBe(1);
  await expect(voice.reserveVoiceAllowance(id, false, 1)).rejects.toMatchObject({ code: "VOICE_LIMIT_REACHED" });
});
it("restores a failed free voice note but caps repeated billable attempts", async () => {
  const user = await users.create({ email: "retry-voice@example.invalid", name: "Test" });
  const id = user._id.toString();
  for (let attempt = 0; attempt < 3; attempt++) {
    await voice.reserveVoiceAllowance(id, false, 10);
    await voice.releaseFreeVoiceAllowance(id);
  }
  await expect(voice.reserveVoiceAllowance(id, false, 10)).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect((await users.findById(id).lean())?.freeVoiceNotesUsed).toBe(0);
});
it("caps Premium voice input at exactly 60 minutes without consuming the free trial", async () => {
  env.VOICE_BILLING_PERIOD_SECONDS_PREMIUM = 3600;
  const user = await users.create({ email: "paid-voice@example.invalid", name: "Test" });
  const id = user._id.toString();
  await SubscriptionModel.create({ userId: id, provider: "razorpay", providerSubscriptionId: "sub_voice", planId: "monthly", planName: "Premium", amount: 49900,
    active: true, status: "active", currentStart: new Date(), currentEnd: new Date(Date.now() + 35 * 86400_000) });
  const attempts = await Promise.allSettled(Array.from({ length: 61 }, () => voice.reserveVoiceAllowance(id, true, 60)));
  expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(60);
  expect((await users.findById(id).lean())?.freeVoiceNotesUsed).toBe(0);
  await expect(voice.reserveVoiceAllowance(id, false, 10)).resolves.toBeUndefined();
});
it("does not refill Premium voice at midnight or on cancellation, but refills on renewal", async () => {
  env.VOICE_BILLING_PERIOD_SECONDS_PREMIUM = 60;
  const user = await users.create({ email: "cycle@example.invalid", name: "Test" });
  const id = user._id.toString();
  const now = Date.now();
  const record = await SubscriptionModel.create({ userId: id, provider: "razorpay", providerSubscriptionId: "sub_cycle", planId: "monthly", planName: "Premium", amount: 49900,
    active: true, status: "active", currentStart: new Date(now), currentEnd: new Date(now + 35 * 86400_000) });
  await voice.reserveVoiceAllowance(id, true, 60);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(now + 86400_000);
    await expect(voice.reserveVoiceAllowance(id, true, 1)).rejects.toMatchObject({ code: "VOICE_LIMIT_REACHED" });
    await SubscriptionModel.updateOne({ _id: record._id }, { $set: { status: "cancelled", currentEnd: new Date(now + 40 * 86400_000) } });
    await expect(voice.reserveVoiceAllowance(id, true, 1)).rejects.toMatchObject({ code: "VOICE_LIMIT_REACHED" });
    await SubscriptionModel.updateOne({ _id: record._id }, { $set: { status: "active", currentStart: new Date(now + 35 * 86400_000), currentEnd: new Date(now + 65 * 86400_000) } });
    vi.setSystemTime(now + 35 * 86400_000);
    await expect(voice.reserveVoiceAllowance(id, true, 60)).resolves.toBeUndefined();
  } finally { vi.useRealTimers(); }
});
afterAll(async () => { await mongoose.disconnect(); await server?.stop(); });

it("allows exactly the configured number of concurrent paid turns", async () => {
  const attempts = await Promise.allSettled(Array.from({ length: 12 }, () => policy.reservePremiumMessage("owner")));
  expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(3);
  for (const result of attempts.filter(result => result.status === "rejected")) {
    expect(result.reason).toMatchObject({ code: "FAIR_USE_LIMIT_REACHED", statusCode: 429 });
  }
});
it("refunds failed text turns to the original day, not the current day", async () => {
  const day = await policy.reservePremiumMessage("owner");
  await policy.releasePremiumMessage("owner", "2000-01-01");
  await policy.reservePremiumMessage("owner");
  await policy.reservePremiumMessage("owner");
  await expect(policy.reservePremiumMessage("owner")).rejects.toMatchObject({ code: "FAIR_USE_LIMIT_REACHED" });
  await policy.releasePremiumMessage("owner", day);
  await expect(policy.reservePremiumMessage("owner")).resolves.toBe(day);
});
it("keeps message, speech, and other accounts' budgets independent", async () => {
  await policy.reserveSpeechCharacters("owner", false, "abcd");
  await expect(policy.reserveSpeechCharacters("owner", false, "x")).rejects.toMatchObject({ code: "SPEECH_LIMIT_REACHED" });
  await expect(policy.reserveSpeechCharacters("other", false, "abcd")).resolves.toBeUndefined();
  await expect(policy.reservePremiumMessage("owner")).resolves.toBeTruthy();
});
it("counts Unicode characters rather than UTF-16 code units and fails closed at zero", async () => {
  await policy.reserveSpeechCharacters("owner", false, "\u{1F600}".repeat(4));
  await expect(policy.reserveSpeechCharacters("owner", false, "x")).rejects.toMatchObject({ code: "SPEECH_LIMIT_REACHED" });
  env.TTS_DAILY_CHARACTERS_FREE = 0;
  await expect(policy.reserveSpeechCharacters("other", false, "x")).rejects.toMatchObject({ code: "SPEECH_LIMIT_REACHED" });
});
it("gives paid users a separate larger speech budget", async () => {
  const owner = new mongoose.Types.ObjectId().toString();
  await SubscriptionModel.create({ userId: owner, provider: "razorpay", providerSubscriptionId: "sub_speech", planId: "monthly", planName: "Premium", amount: 49900,
    active: true, status: "active", currentStart: new Date(), currentEnd: new Date(Date.now() + 35 * 86400_000) });
  await expect(policy.reserveSpeechCharacters(owner, true, "12345678")).resolves.toBeUndefined();
  await expect(policy.reserveSpeechCharacters(owner, true, "x")).rejects.toMatchObject({ code: "SPEECH_LIMIT_REACHED" });
});
it("exposes limits and an exact UTC reset without extending the billing period", () => {
  expect(policy.dailyWindow(new Date("2026-10-17T23:59:59Z"))).toEqual({ day: "2026-10-17", resetsAt: new Date("2026-10-18T00:00:00Z") });
  expect(policy.dailyWindow(new Date("2026-10-18T00:00:00Z")).day).toBe("2026-10-18");
  expect(policy.fairUsePolicy(true)).toMatchObject({ dailyMessages: 3, dailySpeechCharacters: null, billingPeriodSpeechCharacters: 8, speechAllowancePeriod: "billing_cycle", resetTimezone: "UTC" });
});

it("caps speech atomically at 10000 Unicode characters and renews only with the paid cycle", async () => {
  env.TTS_BILLING_PERIOD_CHARACTERS_PREMIUM = 10000;
  const speaker = new mongoose.Types.ObjectId().toString();
  const now = Date.now();
  const record = await SubscriptionModel.create({ userId: speaker, provider: "razorpay", providerSubscriptionId: "sub_speaker", planId: "monthly", planName: "Premium", amount: 49900,
    active: true, status: "active", currentStart: new Date(now), currentEnd: new Date(now + 35 * 86400_000) });
  const attempts = await Promise.allSettled(Array.from({ length: 11 }, () => policy.reserveSpeechCharacters(speaker, true, "\u{1F600}".repeat(1000))));
  expect(attempts.filter(result => result.status === "fulfilled")).toHaveLength(10);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(now + 86400_000);
    await expect(policy.reserveSpeechCharacters(speaker, true, "x")).rejects.toMatchObject({ code: "SPEECH_LIMIT_REACHED" });
    await SubscriptionModel.updateOne({ _id: record._id }, { $set: { status: "cancelled", currentEnd: new Date(now + 40 * 86400_000) } });
    await expect(policy.reserveSpeechCharacters(speaker, true, "x")).rejects.toMatchObject({ code: "SPEECH_LIMIT_REACHED" });
    await SubscriptionModel.updateOne({ _id: record._id }, { $set: { status: "active", currentStart: new Date(now + 35 * 86400_000), currentEnd: new Date(now + 65 * 86400_000) } });
    vi.setSystemTime(now + 35 * 86400_000);
    await expect(policy.reserveSpeechCharacters(speaker, true, "new cycle")).resolves.toBeUndefined();
  } finally { vi.useRealTimers(); }
});

it("fails closed when Premium speech has no verified billing period", async () => {
  await expect(policy.reserveSpeechCharacters(new mongoose.Types.ObjectId().toString(), true, "hello")).rejects.toMatchObject({ code: "VOICE_LIMIT_REACHED" });
});
