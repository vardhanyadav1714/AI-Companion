import mongoose from "mongoose";
import type * as AuthCodes from "./auth-codes.js";
import type * as AuthSessions from "./auth-sessions.js";
import type { EmailCodeModel } from "../models/email-code.model.js";
import type { AuthSessionModel } from "../models/auth-session.model.js";
import type { UserModel } from "../models/user.model.js";
import Fastify from "fastify";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

let mongo: MongoMemoryServer;
let codes: typeof AuthCodes;
let sessions: typeof AuthSessions;
let EmailCode: typeof EmailCodeModel;
let AuthSession: typeof AuthSessionModel;
let User: typeof UserModel;
beforeAll(async () => {
  process.env.JWT_SECRET = "isolated-security-test-secret-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  codes = await import("./auth-codes.js");
  sessions = await import("./auth-sessions.js");
  ({ EmailCodeModel: EmailCode } = await import("../models/email-code.model.js"));
  ({ AuthSessionModel: AuthSession } = await import("../models/auth-session.model.js"));
  ({ UserModel: User } = await import("../models/user.model.js"));
  const { SecurityCounterModel } = await import("../models/security-counter.model.js");
  await Promise.all([EmailCode.init(), AuthSession.init(), User.init(), SecurityCounterModel.init()]);
}, 120_000);
beforeEach(async () => { for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({}); });
afterAll(async () => { await mongoose.disconnect(); await mongo?.stop(); });
const email = "security@example.invalid";
async function code() { return EmailCode.create({ email, purpose: "sign_in", codeHash: codes.hashAuthSecret(email, "123456"), expiresAt: new Date(Date.now() + 60_000) }); }

it("permits only one concurrent email cooldown reservation", async () => {
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => codes.reserveEmailCode(email)));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
});
it("never exceeds an atomic daily budget under concurrent requests", async () => {
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => codes.reserveSecurityBudget("test-budget", 3, new Date(Date.now() + 60_000))));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(3);
});
it("allows a correct code to be consumed exactly once", async () => {
  await code();
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => codes.consumeEmailCode(email, "123456", "sign_in")));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
});
it("caps incorrect attempts atomically and rejects a correct code after exhaustion", async () => {
  const record = await code();
  await Promise.allSettled(Array.from({ length: 20 }, () => codes.consumeEmailCode(email, "654321", "sign_in")));
  expect((await EmailCode.findById(record._id))?.attempts).toBe(5);
  await expect(codes.consumeEmailCode(email, "123456", "sign_in")).rejects.toThrow();
});
it("does not fall back to an older unconsumed code", async () => {
  await code();
  await EmailCode.create({ email, purpose: "sign_in", codeHash: codes.hashAuthSecret(email, "654321"), attempts: 5, expiresAt: new Date(Date.now() + 60_000), createdAt: new Date(Date.now() + 1000) });
  await expect(codes.consumeEmailCode(email, "123456", "sign_in")).rejects.toThrow();
});
it("does not use a sign-in code for deletion", async () => {
  await code();
  await expect(codes.consumeEmailCode(email, "123456", "account_deletion")).rejects.toThrow();
});
it("rotates refresh tokens, tolerates parallel refresh, and revokes both token types", async () => {
  const user = await User.create({ email, name: "Test", dateOfBirth: new Date("2000-01-01") });
  const original = await sessions.createAuthSession(user.toObject());
  const rotations = await Promise.all(Array.from({ length: 4 }, () => sessions.rotateAuthSession(original.refreshToken)));
  expect(new Set(rotations.map(result => result.refreshToken)).size).toBe(1);
  expect(rotations[0]!.refreshToken).not.toBe(original.refreshToken);
  const { verifyAccessToken } = await import("./tokens.js");
  const payload = verifyAccessToken(original.accessToken);
  await sessions.requireActiveSession(payload.sid, payload.sub);
  await sessions.revokeAuthSessions(payload.sub, payload.sid);
  await expect(sessions.requireActiveSession(payload.sid, payload.sub)).rejects.toThrow();
  await expect(sessions.rotateAuthSession(rotations[0]!.refreshToken)).rejects.toThrow();
});
it("revokes a session when an old refresh token is replayed outside the grace period", async () => {
  const user = await User.create({ email, name: "Test" });
  const original = await sessions.createAuthSession(user.toObject());
  const rotated = await sessions.rotateAuthSession(original.refreshToken);
  await AuthSession.updateMany({}, { $set: { previousUntil: new Date(0) } });
  await expect(sessions.rotateAuthSession(original.refreshToken)).rejects.toThrow();
  await expect(sessions.rotateAuthSession(rotated.refreshToken)).rejects.toThrow();
});
it("refuses new sessions for accounts undergoing deletion", async () => {
  const user = await User.create({ email, name: "Test", deletionRequestedAt: new Date() });
  await expect(sessions.createAuthSession(user.toObject())).rejects.toThrow();
});

it("reserves weighted voice seconds without crossing the allowance", async () => {
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => codes.reserveSecurityBudget("voice-weighted", 10, new Date(Date.now() + 60_000), 3)));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(3);
});

it("permits only one active voice request and allows the next after release", async () => {
  const { acquireVoiceLease } = await import("./voice-policy.js");
  const release = await acquireVoiceLease("test-user");
  await expect(acquireVoiceLease("test-user")).rejects.toMatchObject({ code: "REPLY_IN_PROGRESS" });
  await release();
  await (await acquireVoiceLease("test-user"))();
});

it("tracks active writes and rejects new operations after deletion starts", async () => {
  const user = await User.create({ email, name: "Test" });
  const { beginUserOperation, finishUserOperation } = await import("./user-operation.js");
  const { UserOperationModel } = await import("../models/user-operation.model.js");
  const id = await beginUserOperation(user._id.toString());
  await User.updateOne({ _id: user._id }, { $set: { deletionRequestedAt: new Date() } });
  await expect(beginUserOperation(user._id.toString())).rejects.toThrow();
  expect(await UserOperationModel.countDocuments({ userId: user._id })).toBe(1);
  await finishUserOperation(id);
  expect(await UserOperationModel.countDocuments({ userId: user._id })).toBe(0);
});

it("requires the originating app's verifier before consuming a mobile sign-in code", async () => {
  const { MobileAuthCodeModel } = await import("../models/mobile-auth-code.model.js");
  const { mobileCodeChallenge } = await import("./google-auth.js");
  const { registerAuthRoutes } = await import("../routes/auth.route.js");
  const { registerErrorHandler } = await import("../middleware/error-handler.js");
  const user = await User.create({ email, name: "Test" });
  const code = "isolated-mobile-authorization-code-long-enough";
  const verifier = "a".repeat(43);
  const record = await MobileAuthCodeModel.create({ userId: user._id, codeHash: codes.hashAuthSecret("mobile-auth", code), codeChallenge: mobileCodeChallenge(verifier), expiresAt: new Date(Date.now() + 60_000) });
  const app = Fastify(); registerErrorHandler(app); await registerAuthRoutes(app);
  try {
    const wrong = await app.inject({ method: "POST", url: "/google/mobile/exchange", payload: { code, codeVerifier: "b".repeat(43) } });
    expect(wrong.statusCode).toBe(400);
    expect((await MobileAuthCodeModel.findById(record._id))?.consumedAt).toBeFalsy();
    const missing = await app.inject({ method: "POST", url: "/google/mobile/exchange", payload: { code } });
    expect(missing.statusCode).toBe(400);
    const valid = await app.inject({ method: "POST", url: "/google/mobile/exchange", payload: { code, codeVerifier: verifier } });
    expect(valid.statusCode).toBe(200);
    const replay = await app.inject({ method: "POST", url: "/google/mobile/exchange", payload: { code, codeVerifier: verifier } });
    expect(replay.statusCode).toBe(400);
  } finally { await app.close(); }
});
