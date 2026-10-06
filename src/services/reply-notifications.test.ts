import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ push: vi.fn(), update: vi.fn() }));
vi.mock("./notifications.js", () => ({ sendPushToUser: mocks.push, pushErrorCode: () => "fcm/send-failed" }));
vi.mock("../models/message.model.js", () => ({ MessageModel: { updateOne: mocks.update } }));
vi.mock("./companion-personas.js", () => ({ getCompanionPersona: () => ({ name: "Aria" }) }));
import { notifyCompanionReply } from "./reply-notifications.js";
const input = { userId: "owner", conversationId: "chat", companionId: "aria", messageId: "saved-reply", content: "Hello" };
const logger = { info: vi.fn(), warn: vi.fn() };
beforeEach(() => { vi.resetAllMocks(); mocks.push.mockResolvedValue({ sent: 1, failed: 0, prunedTokens: 0 }); mocks.update.mockResolvedValue({}); });

it("pushes a saved normal reply to its owner with navigation identifiers", async () => {
  await notifyCompanionReply(input, logger);
  expect(mocks.push).toHaveBeenCalledWith("owner", { title: "Aria", body: "Hello" }, { kind: "reply", conversationId: "chat", companionId: "aria", messageId: "saved-reply" });
  expect(mocks.update).toHaveBeenCalledWith({ _id: "saved-reply", userId: "owner" }, { $set: { "metadata.push": expect.objectContaining({ status: "accepted", sent: 1 }) } });
});
it("preserves the chat response if Firebase fails", async () => {
  mocks.push.mockRejectedValue(new Error("provider unavailable"));
  await expect(notifyCompanionReply(input, logger)).resolves.toBeUndefined();
  expect(mocks.update).toHaveBeenCalledWith(expect.anything(), { $set: { "metadata.push": expect.objectContaining({ status: "failed", errorCodes: ["fcm/send-failed"] }) } });
});
it("does not fail a saved reply when recording diagnostics fails", async () => {
  mocks.update.mockRejectedValue(new Error("db unavailable"));
  await expect(notifyCompanionReply(input, logger)).resolves.toBeUndefined();
  expect(logger.warn).toHaveBeenCalled();
});
it("records no registered devices without treating it as delivery success", async () => {
  mocks.push.mockResolvedValue({ sent: 0, failed: 0, prunedTokens: 0 });
  await notifyCompanionReply(input, logger);
  expect(mocks.update).toHaveBeenCalledWith(expect.anything(), { $set: { "metadata.push": expect.objectContaining({ status: "no-devices" }) } });
});
