import { beforeEach, expect, it, vi } from "vitest";
const update = vi.hoisted(() => vi.fn());
vi.mock("../models/conversation.model.js", () => ({ConversationModel:{updateOne:update}}));
import { saveConversationContext } from "./conversation-context.js";

beforeEach(() => {update.mockReset(); update.mockResolvedValue({matchedCount:1});});
it("writes only allowed fields under an owner-scoped filter", async () => {
  await saveConversationContext("owner", "chat", "No emojis. My dog's name is Milo", {}, "507f1f77bcf86cd799439011");
  expect(update.mock.calls[0]![0]).toEqual({_id:"chat",userId:"owner"});
  expect(update.mock.calls[0]![1].at(-1)).toEqual({$set:{
    "metadata.conversationPreferences.noEmoji":{$literal:true},
    "metadata.namedFacts.dogName":{$literal:{value:"Milo", sourceMessageId:"507f1f77bcf86cd799439011"}}
  }});
});
it("does not write on ordinary messages and rejects a missing conversation", async () => {
  await saveConversationContext("owner", "chat", "hello", {}, "source");
  expect(update).not.toHaveBeenCalled();
  update.mockResolvedValue({matchedCount:0});
  await expect(saveConversationContext("owner", "chat", "No advice", {}, "source")).rejects.toThrow("Conversation not found");
});
it("propagates persistence failure to the enclosing turn rollback", async () => {
  update.mockRejectedValue(new Error("database unavailable"));
  await expect(saveConversationContext("owner", "chat", "No questions", {}, "source")).rejects.toThrow("database unavailable");
});
