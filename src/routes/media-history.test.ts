import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AppError } from "../errors/app-error.js";

const mocks = vi.hoisted(() => ({ find: vi.fn(), sort: vi.fn(), attachment: vi.fn(), generate: vi.fn() }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: async () => ({ auth: { userId: "owner" } }) }));
vi.mock("../models/conversation.model.js", () => ({ ConversationModel: { findOne: () => ({ lean: async () => ({ companionId: "eva" }) }) } }));
vi.mock("../models/message.model.js", () => ({ MessageModel: { find: mocks.find } }));
vi.mock("../services/media-storage.js", () => ({ getPrivateMediaReference: mocks.attachment }));
vi.mock("../services/companion.js", () => ({ generateEvaReply: mocks.generate }));
beforeAll(() => { Object.assign(process.env, { MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", JWT_SECRET: "test-secret-that-is-long-enough" }); });
beforeEach(() => { vi.resetAllMocks(); });

async function app() {
  const server = Fastify();
  const { registerConversationRoutes } = await import("./conversations.route.js");
  const { registerErrorHandler } = await import("../middleware/error-handler.js");
  registerErrorHandler(server);
  await registerConversationRoutes(server);
  return server;
}

it("reloads owned voice/image references in chronological order from the latest history", async () => {
  const id = "507f1f77bcf86cd799439011";
  const record = (role: "user" | "assistant", mimeType: string, date: number) => ({ _id: id, role, content: "caption", createdAt: new Date(date), metadata: { kind: mimeType.startsWith("audio/") ? "voice" : "image", media: { id, mimeType, size: 12, path: `/api/v1/media/${id}` } } });
  mocks.sort.mockReturnValue({ limit: () => ({ lean: async () => [record("assistant", "audio/mpeg", 2), record("user", "image/png", 1)] }) });
  mocks.find.mockReturnValue({ sort: mocks.sort });
  const server = await app();
  try {
    const response = await server.inject({ method: "GET", url: `/${id}/messages` });
    expect(response.statusCode).toBe(200);
    expect(mocks.find).toHaveBeenCalledWith({ userId: "owner", conversationId: id });
    expect(mocks.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    expect(response.json().data.messages.map((message: { media: { mimeType: string } }) => message.media.mimeType)).toEqual(["image/png", "audio/mpeg"]);
  } finally { await server.close(); }
});

it("rejects another user's image before invoking the AI or consuming quota", async () => {
  mocks.attachment.mockRejectedValue(AppError.notFound("Media not found"));
  const server = await app();
  try {
    const response = await server.inject({ method: "POST", url: "/507f1f77bcf86cd799439011/messages", payload: { content: "photo", mediaId: "507f1f77bcf86cd799439012" } });
    expect(response.statusCode).toBe(404);
    expect(mocks.attachment).toHaveBeenCalledWith("owner", "507f1f77bcf86cd799439012");
    expect(mocks.generate).not.toHaveBeenCalled();
  } finally { await server.close(); }
});
