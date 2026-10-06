import Fastify from "fastify";
import { beforeAll, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ notify: vi.fn(), create: vi.fn() }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: async () => ({ auth: { userId: "owner", user: { name: "Tester" } } }) }));
vi.mock("../models/conversation.model.js", () => ({ ConversationModel: { findOne: () => ({ lean: async () => ({ companionId: "eva" }) }), findByIdAndUpdate: async () => {} } }));
vi.mock("../models/message.model.js", () => ({ MessageModel: { find: () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }), create: mocks.create } }));
vi.mock("../services/companion.js", () => ({ generateEvaReply: async () => "Your reply" }));
vi.mock("../services/companion-memory.js", () => ({ getRelevantMemories: async () => [], rememberConversationTurn: async () => {} }));
vi.mock("../services/message-quota.js", () => ({ consumeMessageQuota: async () => ({ premium: true }), releaseMessageQuota: vi.fn() }));
vi.mock("../services/reply-notifications.js", () => ({ notifyCompanionReply: mocks.notify }));
beforeAll(() => { Object.assign(process.env, { MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", JWT_SECRET: "test-secret-that-is-long-enough" }); });
it("sends a normal text reply push only after the assistant message is saved", async () => {
  mocks.create.mockImplementation(async record => ({ _id: record.role, toObject: () => ({ ...record, _id: record.role, createdAt: new Date() }) }));
  const app = Fastify();
  const { registerConversationRoutes } = await import("./conversations.route.js");
  await registerConversationRoutes(app);
  try {
    const response = await app.inject({ method: "POST", url: "/507f1f77bcf86cd799439011/messages", payload: { content: "Hello" } });
    expect(response.statusCode).toBe(200);
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner", conversationId: "507f1f77bcf86cd799439011", messageId: "assistant", content: "Your reply" }), expect.anything());
    expect(mocks.create.mock.invocationCallOrder[1]).toBeLessThan(mocks.notify.mock.invocationCallOrder[0]!);
  } finally { await app.close(); }
});
