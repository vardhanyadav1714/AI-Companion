import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), find: vi.fn(), update: vi.fn() }));
vi.mock("../models/chat-request.model.js", () => ({ ChatRequestModel: { createIndexes: async () => {}, create: mocks.create, findOne: () => ({ lean: mocks.find }), updateOne: mocks.update } }));
import { claimChatRequest, completeChatRequest } from "./chat-request.js";
const input = { conversationId: "chat", content: "hello" };
const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
beforeEach(() => { vi.resetAllMocks(); mocks.create.mockResolvedValue({ _id: "claim" }); mocks.update.mockResolvedValue({}); });
it("leaves ordinary sends unchanged when there is no request ID", async () => {
  expect(await claimChatRequest("owner", undefined, input)).toBeUndefined();
  expect(mocks.create).not.toHaveBeenCalled();
});
it("claims a request under the authenticated user", async () => {
  expect(await claimChatRequest("owner", "request", input)).toEqual({ id: "claim", response: undefined });
  expect(mocks.create).toHaveBeenCalledWith({ userId: "owner", requestId: "request", digest });
});
it("returns the saved response for a retry instead of generating another reply", async () => {
  mocks.create.mockRejectedValue({ code: 11000 });
  mocks.find.mockResolvedValue({ _id: "claim", digest, response: { reply: "saved" } });
  expect((await claimChatRequest("owner", "request", input))?.response).toEqual({ reply: "saved" });
});
it("refuses concurrent or unconfirmed attempts", async () => {
  mocks.create.mockRejectedValue({ code: 11000 }); mocks.find.mockResolvedValue({ _id: "claim", digest });
  await expect(claimChatRequest("owner", "request", input)).rejects.toMatchObject({ statusCode: 409 });
});
it("rejects the same request ID with changed content or conversation", async () => {
  mocks.create.mockRejectedValue({ code: 11000 }); mocks.find.mockResolvedValue({ _id: "claim", digest: "different" });
  await expect(claimChatRequest("owner", "request", input)).rejects.toMatchObject({ statusCode: 400 });
});
it("persists the response for retry recovery", async () => {
  await completeChatRequest("claim", { reply: "saved" });
  expect(mocks.update).toHaveBeenCalledWith({ _id: "claim" }, { $set: { response: { reply: "saved" } } });
});
