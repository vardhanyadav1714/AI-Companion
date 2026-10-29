import mongoose from "mongoose";
import type { UserModel } from "../models/user.model.js";
import type { AuthSessionModel } from "../models/auth-session.model.js";
import type { UserOperationModel } from "../models/user-operation.model.js";
import type { deleteAccountData } from "./account-deletion.js";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ media: vi.fn(), memory: vi.fn(), journal: vi.fn() }));
vi.mock("./recovery-journal.js", () => ({ recordDeletionForRecovery: mocks.journal }));
vi.mock("./media-storage.js", () => ({ deleteMediaForUser: mocks.media }));
vi.mock("./companion-memory.js", () => ({ deleteMemoriesForUser: mocks.memory }));
let mongo: MongoMemoryServer;
let User: typeof UserModel;
let Session: typeof AuthSessionModel;
let Operation: typeof UserOperationModel;
let deletion: typeof deleteAccountData;
beforeAll(async () => {
  Object.assign(process.env, { JWT_SECRET: "account-deletion-test-secret-long-enough", MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test" });
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ UserModel: User } = await import("../models/user.model.js"));
  ({ AuthSessionModel: Session } = await import("../models/auth-session.model.js"));
  ({ UserOperationModel: Operation } = await import("../models/user-operation.model.js"));
  ({ deleteAccountData: deletion } = await import("./account-deletion.js"));
}, 120_000);
beforeEach(async () => {
  for (const collection of Object.values(mongoose.connection.collections)) await collection.deleteMany({});
  vi.resetAllMocks(); mocks.media.mockResolvedValue(undefined);
  mocks.journal.mockResolvedValue(undefined);
  mocks.memory.mockResolvedValue({ localDeleted: 0, external: { attempted: true, deleted: 0, failed: 0 } });
});
afterAll(async () => { await mongoose.disconnect(); await mongo?.stop(); });
async function user() {
  const record = await User.create({ email: "delete-test@example.invalid", name: "Test", dateOfBirth: new Date("2000-01-01") });
  const { createAuthSession } = await import("./auth-sessions.js");
  await createAuthSession(record.toObject());
  return record;
}
it("blocks sessions and defers cleanup while an authenticated write is still running", async () => {
  const record = await user();
  const operation = await Operation.create({ userId: record._id, expiresAt: new Date(Date.now() + 60_000) });
  await expect(deletion(record._id.toString())).rejects.toMatchObject({ statusCode: 503 });
  expect((await User.findById(record._id))?.deletionRequestedAt).toBeTruthy();
  expect(await Session.countDocuments({ userId: record._id })).toBe(0);
  expect(mocks.media).not.toHaveBeenCalled();
  await Operation.deleteOne({ _id: operation._id });
  await expect(deletion(record._id.toString())).resolves.toMatchObject({ deleted: { user: 1 } });
  expect(await User.findById(record._id)).toBeNull();
});
it("retains the blocked account for retry if external memory cleanup fails", async () => {
  const record = await user();
  mocks.memory.mockResolvedValueOnce({ localDeleted: 0, external: { attempted: true, deleted: 0, failed: 1 } });
  await expect(deletion(record._id.toString())).rejects.toMatchObject({ statusCode: 503 });
  expect(await User.findById(record._id)).not.toBeNull();
  expect(await Session.countDocuments({ userId: record._id })).toBe(0);
  await expect(deletion(record._id.toString())).resolves.toMatchObject({ deleted: { user: 1 } });
});
it("deletes private character definitions along with the account", async () => {
  const record = await user();
  const { CustomCompanionModel } = await import("../models/custom-companion.model.js");
  await CustomCompanionModel.create({ userId: record._id, slot: 0, name: "Private", age: 24, avatarId: "eva",
    traits: ["Caring"], language: "Automatic", conversationStyle: "natural" });
  await deletion(record._id.toString());
  expect(await CustomCompanionModel.countDocuments({ userId: record._id })).toBe(0);
});
it("retains the blocked account and stops cleanup if independent deletion recording fails", async () => {
  const record=await user();mocks.journal.mockRejectedValueOnce(Error('JournalUnavailable'));
  await expect(deletion(record._id.toString())).rejects.toThrow('JournalUnavailable');
  expect((await User.findById(record._id))?.deletionRequestedAt).toBeTruthy();
  expect(await Session.countDocuments({userId:record._id})).toBe(0);
  expect(mocks.media).not.toHaveBeenCalled();expect(mocks.memory).not.toHaveBeenCalled();
});
