import Fastify from "fastify";
import type * as ReportModule from "../models/report.model.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ message: vi.fn(), conversation: vi.fn(), create: vi.fn() }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: async () => ({ auth: { userId: "111111111111111111111111" } }) }));
vi.mock("../models/message.model.js", () => ({ MessageModel: { findOne: mocks.message } }));
vi.mock("../models/conversation.model.js", () => ({ ConversationModel: { findOne: mocks.conversation } }));
vi.mock("../models/report.model.js", async importOriginal => ({
  ...await importOriginal<typeof ReportModule>(),
  ReportModel: { create: mocks.create }
}));
import { registerReportRoutes } from "./reports.route.js";

const apps: ReturnType<typeof Fastify>[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.message.mockReturnValue({ lean: async () => ({ conversationId: "222222222222222222222222" }) });
  mocks.conversation.mockReturnValue({ lean: async () => ({}) });
  mocks.create.mockResolvedValue({ _id: "report" });
});
afterEach(async () => { for (const app of apps.splice(0)) await app.close(); });

async function report(body: object) {
  const app = Fastify(); apps.push(app);
  app.setErrorHandler((error, _request, reply) => reply.code((error as { statusCode?: number }).statusCode || 400).send({ error: "rejected" }));
  await registerReportRoutes(app);
  return app.inject({ method: "POST", url: "/", payload: body });
}

describe("report ownership", () => {
  it("rejects an unknown, other-user, or non-assistant message", async () => {
    mocks.message.mockReturnValue({ lean: async () => null });
    expect((await report({ messageId: "333333333333333333333333" })).statusCode).toBe(404);
    expect(mocks.message).toHaveBeenCalledWith(expect.objectContaining({ userId: "111111111111111111111111", role: "assistant" }));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("checks the supplied conversation against the message", async () => {
    await report({ messageId: "333333333333333333333333", conversationId: "222222222222222222222222" });
    expect(mocks.message.mock.calls[0][0].conversationId.toString()).toBe("222222222222222222222222");
  });
  it("derives and checks the owned conversation when only a message is supplied", async () => {
    expect((await report({ messageId: "333333333333333333333333" })).statusCode).toBe(200);
    expect(mocks.conversation.mock.calls[0][0]._id.toString()).toBe("222222222222222222222222");
    expect(mocks.create.mock.calls[0][0].conversationId.toString()).toBe("222222222222222222222222");
  });
  it("rejects a missing owned conversation", async () => {
    mocks.conversation.mockReturnValue({ lean: async () => null });
    expect((await report({ conversationId: "222222222222222222222222" })).statusCode).toBe(404);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("preserves general reporting and validates identifiers", async () => {
    expect((await report({ reason: "unsafe_content", details: "Concern" })).statusCode).toBe(200);
    expect((await report({ messageId: "invalid" })).statusCode).toBe(400);
  });
});
