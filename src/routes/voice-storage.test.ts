import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AppError } from "../errors/app-error.js";
const speechBudget = vi.hoisted(() => vi.fn());
const synthesize = vi.hoisted(() => vi.fn());
vi.mock("../services/fair-use.js", () => ({ reserveSpeechCharacters: speechBudget }));
const mocks = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn(), removeMessage: vi.fn(), create: vi.fn(), release: vi.fn(), notify: vi.fn(), consume: vi.fn(), transcribe: vi.fn(), voiceAllowance: vi.fn(), freeVoiceRelease: vi.fn() }));
vi.mock("../services/reply-notifications.js", () => ({ notifyCompanionReply: mocks.notify }));
vi.mock("../services/voice-policy.js", () => ({ validateVoiceDuration: async () => 5, reserveVoiceAllowance: mocks.voiceAllowance, releaseFreeVoiceAllowance: mocks.freeVoiceRelease, acquireVoiceLease: async () => async () => {} }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: async () => ({ auth: { userId: "owner", user: { name: "Tester" } } }) }));
vi.mock("../models/conversation.model.js", () => ({ ConversationModel: { findOne: () => ({ lean: async () => ({ companionId: "eva" }) }), findByIdAndUpdate: async () => {} } }));
vi.mock("../models/message.model.js", () => ({ MessageModel: { find: () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }), create: mocks.create, deleteOne: () => ({ exec: mocks.removeMessage }) } }));
vi.mock("../services/media-storage.js", () => ({ decodeMedia: () => Buffer.alloc(1), savePrivateMedia: mocks.save, deletePrivateMedia: mocks.remove }));
vi.mock("../services/companion.js", () => ({ generateEvaReply: async () => "hello" }));
vi.mock("../services/companion-memory.js", () => ({ getRelevantMemories: async () => [], rememberConversationTurn: async () => {} }));
vi.mock("../services/message-quota.js", () => ({ consumeMessageQuota: mocks.consume, releaseMessageQuota: mocks.release }));
vi.mock("../services/speech.js", () => ({ transcribeUserAudio: mocks.transcribe, synthesizeCompanionSpeech: synthesize }));
beforeAll(() => { Object.assign(process.env, { MEDIA_STORAGE_ENABLED: "true", MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", JWT_SECRET: "test-secret-that-is-long-enough" }); });
beforeEach(() => {
  vi.resetAllMocks();
  speechBudget.mockResolvedValue(undefined);
  synthesize.mockResolvedValue({ audioBase64: "reply", mimeType: "audio/wav" });
  mocks.voiceAllowance.mockResolvedValue(undefined);
  mocks.freeVoiceRelease.mockResolvedValue(undefined);
  mocks.consume.mockResolvedValue({ premium: true });
  mocks.transcribe.mockResolvedValue({ transcript: "hello" });
  mocks.remove.mockResolvedValue(undefined);
  mocks.release.mockResolvedValue(undefined);
  mocks.removeMessage.mockResolvedValue({ deletedCount: 1 });
  mocks.save.mockResolvedValueOnce({ id: "507f1f77bcf86cd799439011", mimeType: "audio/wav", size: 12 }).mockResolvedValueOnce({ id: "507f1f77bcf86cd799439012", mimeType: "audio/wav", size: 12 });
  mocks.create.mockImplementation(async record => ({ _id: "message", toObject: () => ({ ...record, _id: "message", createdAt: new Date() }) }));
});

it("does not call paid STT when the free quota is exhausted", async () => {
  mocks.consume.mockRejectedValueOnce(AppError.messageLimitReached(10));
  expect((await send()).statusCode).toBe(402);
  expect(mocks.transcribe).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
});
it("rejects an exhausted free voice trial before paid STT and restores the free message", async () => {
  mocks.consume.mockResolvedValueOnce({ premium: false, freeUsed: 1, freeLimit: 10, freeRemaining: 9 });
  mocks.voiceAllowance.mockRejectedValueOnce(new AppError("Your free voice note is used", "VOICE_LIMIT_REACHED", 429));
  expect((await send()).statusCode).toBe(429);
  expect(mocks.transcribe).not.toHaveBeenCalled();
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(mocks.freeVoiceRelease).not.toHaveBeenCalled();
});
it("restores the single free voice trial when transcription fails", async () => {
  mocks.consume.mockResolvedValueOnce({ premium: false, freeUsed: 1, freeLimit: 10, freeRemaining: 9 });
  mocks.transcribe.mockRejectedValueOnce(new Error("STT unavailable"));
  expect((await send()).statusCode).toBe(500);
  expect(mocks.freeVoiceRelease).toHaveBeenCalledWith("owner");
  expect(mocks.release).toHaveBeenCalledTimes(1);
});

it("restores the reserved free slot when transcription fails", async () => {
  mocks.transcribe.mockRejectedValueOnce(new Error("STT unavailable"));
  expect((await send()).statusCode).toBe(500);
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("rejects non-audio uploads before quota or speech processing", async () => {
  expect((await send("image/png")).statusCode).toBe(400);
  expect(mocks.consume).not.toHaveBeenCalled();
  expect(mocks.transcribe).not.toHaveBeenCalled();
});

it("cleans both uploads and partial messages when voice persistence fails", async () => {
  mocks.create.mockReset().mockResolvedValueOnce({ _id: "partial" }).mockRejectedValueOnce(new Error("MongoDB write failed"));
  expect((await send()).statusCode).toBe(500);
  expect(mocks.remove).toHaveBeenCalledTimes(2);
  expect(mocks.removeMessage).toHaveBeenCalledTimes(2);
  expect(mocks.release).toHaveBeenCalledTimes(1);
  expect(mocks.notify).not.toHaveBeenCalled();
});

it("returns the saved voice reply when push delivery fails without refunding it", async () => {
  mocks.notify.mockRejectedValueOnce(new Error("FCM unavailable"));
  expect((await send()).statusCode).toBe(200);
  expect(mocks.release).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
  expect(mocks.removeMessage).not.toHaveBeenCalled();
});
async function send(mimeType = "audio/wav") {
  const app = Fastify();
  const { registerVoiceRoutes } = await import("./voice.route.js");
  await registerVoiceRoutes(app);
  try { return await app.inject({ method: "POST", url: "/chat", payload: { conversationId: "507f1f77bcf86cd799439011", companionId: "eva", audioBase64: "user", mimeType } }); }
  finally { await app.close(); }
}
it("keeps the reply as text without a second TTS call when speech budget is exhausted", async () => {
  speechBudget.mockRejectedValueOnce(new AppError("Speech allowance exhausted", "SPEECH_LIMIT_REACHED", 429));
  const response = await send();
  expect(response.statusCode).toBe(200);
  expect(response.json().data).toMatchObject({ reply: "hello", audio: null, speechLimitReached: true });
  expect(synthesize).not.toHaveBeenCalled();
  expect(mocks.create.mock.calls[1]![0].metadata.kind).toBe("text");
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.release).not.toHaveBeenCalled();
});
it("persists both sides of voice chat while preserving the existing base64 response", async () => {
  const response = await send();
  expect(response.statusCode).toBe(200);
  expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner", content: "hello", messageId: "message" }), expect.anything());
  expect(synthesize).toHaveBeenCalledExactlyOnceWith("hello", "eva", "english");
  expect(response.json().data.audio).toMatchObject({ base64: "reply", media: { id: "507f1f77bcf86cd799439012" } });
  expect(response.json().data.userMessage.media.path).toBe("/api/v1/media/507f1f77bcf86cd799439011");
  expect(response.json().data.assistantMessage.media.path).toBe("/api/v1/media/507f1f77bcf86cd799439012");
  expect(mocks.create.mock.calls[0]![0].metadata.media.id).toBe("507f1f77bcf86cd799439011");
  expect(mocks.create.mock.calls[1]![0].metadata.media.id).toBe("507f1f77bcf86cd799439012");
});
it("cleans the first upload and restores quota if the second upload fails", async () => {
  mocks.save.mockReset().mockResolvedValueOnce({ id: "user-media" }).mockRejectedValueOnce(new Error("storage failure"));
  expect((await send()).statusCode).toBe(500);
  expect(mocks.remove).toHaveBeenCalledWith("owner", "user-media");
  expect(mocks.release).toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});
