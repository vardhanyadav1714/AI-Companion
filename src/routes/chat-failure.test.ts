import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AppError } from "../errors/app-error.js";

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  consume: vi.fn(),
  release: vi.fn(),
  createMessage: vi.fn(),
  remember: vi.fn(),
  synthesize: vi.fn(), history: vi.fn(), remove: vi.fn()
}));
vi.mock("../middleware/auth.js", () => ({ requireAuth: async () => ({ auth: { userId: "user-1", user: { name: "Vardhan" } } }) }));
vi.mock("../services/voice-policy.js", () => ({ validateVoiceDuration: async () => 5, reserveVoiceAllowance: async () => {}, releaseFreeVoiceAllowance: async () => {}, acquireVoiceLease: async () => async () => {} }));
vi.mock("../models/conversation.model.js", () => ({
  ConversationModel: { findOne: () => ({ lean: async () => ({ companionId: "eva" }) }) }
}));
vi.mock("../models/message.model.js", () => ({
  MessageModel: {
    find: () => ({ sort: () => ({ limit: () => ({ lean: mocks.history }) }) }),
    create: mocks.createMessage,
    deleteOne: () => ({ exec: mocks.remove })
  }
}));
vi.mock("../services/companion.js", () => ({ generateEvaReply: mocks.generate }));
vi.mock("../services/message-quota.js", () => ({ consumeMessageQuota: mocks.consume, releaseMessageQuota: mocks.release }));
vi.mock("../services/companion-memory.js", () => ({
  getRelevantMemories: async () => [], rememberConversationTurn: mocks.remember
}));
vi.mock("../services/sarvam.js", () => ({
  transcribeWithSarvam: async () => ({ transcript: "hello" }), synthesizeWithSarvam: mocks.synthesize
}));

beforeAll(() => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";
});

const usage = { premium: false, freeUsed: 1, freeLimit: 10, freeRemaining: 9 };
const audioBase64 = Buffer.from("RIFF\0\0\0\0WAVE").toString("base64");
beforeEach(() => {
  vi.resetAllMocks();
  mocks.consume.mockResolvedValue(usage);
  mocks.release.mockResolvedValue(undefined);
  mocks.generate.mockRejectedValue(AppError.serviceUnavailable("AI temporarily unavailable"));
  mocks.history.mockResolvedValue([]);
  mocks.remove.mockResolvedValue({ deletedCount: 1 });
});

it.each(["text", "voice"])("restores quota when loading %s history fails", async kind => {
  mocks.history.mockRejectedValueOnce(new Error("MongoDB read failed"));
  const app = Fastify();
  const { registerConversationRoutes } = await import("./conversations.route.js");
  const { registerVoiceRoutes } = await import("./voice.route.js");
  await app.register(registerConversationRoutes, { prefix: "/conversations" });
  await app.register(registerVoiceRoutes, { prefix: "/voice" });
  try {
    const id = "507f1f77bcf86cd799439011";
    const r = await app.inject({ method: "POST", url: kind === "text" ? `/conversations/${id}/messages` : "/voice/chat",
      payload: kind === "text" ? { content: "hello" } : { conversationId: id, audioBase64, mimeType: "audio/wav" } });
    expect(r.statusCode).toBe(500);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.generate).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it("cleans partial text writes and restores quota when the assistant save fails", async () => {
  mocks.generate.mockResolvedValueOnce("reply");
  mocks.createMessage.mockResolvedValueOnce({ _id: "partial-user" }).mockRejectedValueOnce(new Error("MongoDB write failed"));
  const app = Fastify();
  const { registerConversationRoutes } = await import("./conversations.route.js");
  await app.register(registerConversationRoutes);
  try {
    expect((await app.inject({ method: "POST", url: "/507f1f77bcf86cd799439011/messages", payload: { content: "hello" } })).statusCode).toBe(500);
    expect(mocks.remove).toHaveBeenCalledTimes(2);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.remember).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it.each(["text", "voice"])("restores the quota and does not persist a failed %s turn", async kind => {
  const app = Fastify();
  const { registerErrorHandler } = await import("../middleware/error-handler.js");
  const { registerConversationRoutes } = await import("./conversations.route.js");
  const { registerVoiceRoutes } = await import("./voice.route.js");
  registerErrorHandler(app);
  await app.register(registerConversationRoutes, { prefix: "/conversations" });
  await app.register(registerVoiceRoutes, { prefix: "/voice" });
  const conversationId = "507f1f77bcf86cd799439011";
  try {
    const response = await app.inject({
      method: "POST",
      url: kind === "text" ? `/conversations/${conversationId}/messages` : "/voice/chat",
      payload: kind === "text" ? { content: "hello" } : { conversationId, audioBase64, mimeType: "audio/wav" }
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe("SERVICE_UNAVAILABLE");
    expect(mocks.release).toHaveBeenCalledTimes(1);
    expect(mocks.release).toHaveBeenCalledWith("user-1", usage);
    expect(mocks.createMessage).not.toHaveBeenCalled();
    expect(mocks.remember).not.toHaveBeenCalled();
    expect(mocks.synthesize).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
