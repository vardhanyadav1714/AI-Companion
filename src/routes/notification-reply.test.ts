import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ claim: vi.fn(), complete: vi.fn(), conversation: vi.fn(), consume: vi.fn(), generate: vi.fn() }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: async () => ({ auth: { userId: "owner", user: { name: "Test" } } }) }));
vi.mock("../models/conversation.model.js", () => ({ ConversationModel: { findOne: (filter: unknown) => ({ lean: () => mocks.conversation(filter) }) } }));
vi.mock("../services/chat-request.js", () => ({ claimChatRequest: mocks.claim, completeChatRequest: mocks.complete }));
vi.mock("../services/message-quota.js", () => ({ consumeMessageQuota: mocks.consume }));
vi.mock("../services/companion.js", () => ({ generateEvaReply: mocks.generate }));

beforeAll(() => {
  Object.assign(process.env, { JWT_SECRET: "test-secret-that-is-long-enough", MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test" });
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.conversation.mockResolvedValue({ companionId: "eva" });
  mocks.claim.mockResolvedValue({ id: "claim", response: { reply: "Already saved", conversationId: "507f1f77bcf86cd799439011" } });
});

async function server() {
  const app = Fastify();
  const { registerConversationRoutes } = await import("./conversations.route.js");
  const { registerErrorHandler } = await import("../middleware/error-handler.js");
  registerErrorHandler(app);
  await app.register(registerConversationRoutes);
  return app;
}

it("returns the previous notification reply without charging or generating again", async () => {
  const app = await server();
  try {
    const response = await app.inject({ method: "POST", url: "/507f1f77bcf86cd799439011/messages",
      payload: { content: "hello", requestId: "6f0b1145-38f2-49d6-a363-0cb26f129c44" } });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.reply).toBe("Already saved");
    expect(mocks.consume).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  } finally { await app.close(); }
});

it("checks conversation ownership before returning a cached reply", async () => {
  mocks.conversation.mockResolvedValue(null);
  const app = await server();
  try {
    const response = await app.inject({ method: "POST", url: "/507f1f77bcf86cd799439011/messages",
      payload: { content: "hello", requestId: "6f0b1145-38f2-49d6-a363-0cb26f129c44" } });
    expect(response.statusCode).toBe(404);
    expect(mocks.conversation).toHaveBeenCalledWith({ _id: "507f1f77bcf86cd799439011", userId: "owner" });
    expect(mocks.claim).not.toHaveBeenCalled();
  } finally { await app.close(); }
});
