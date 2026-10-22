import { ConversationModel } from "../models/conversation.model.js";
import { AppError } from "../errors/app-error.js";
import { conversationPreferenceUpdate, readConversationPreferences } from "./companion-prompt.js";
import { namedFactUpdate } from "./conversation-facts.js";

export async function saveConversationContext(userId: string, conversationId: string, content: string, metadata: unknown, sourceMessageId: string): Promise<void> {
  const patch = {
    ...conversationPreferenceUpdate(content, readConversationPreferences(metadata)),
    ...namedFactUpdate(content, sourceMessageId)
  };
  if (!Object.keys(patch).length) return;
  const objectOrEmpty = (path: string) => ({ $cond: [{ $eq: [{ $type: `$${path}` }, "object"] }, `$${path}`, {}] });
  const parents = [...new Set(Object.keys(patch).map(key => key.slice(0, key.lastIndexOf("."))))];
  // Normalize legacy Mixed fields and patch against the current document atomically.
  // Literal values prevent user-provided content from becoming aggregation expressions.
  const result = await ConversationModel.updateOne({_id: conversationId, userId}, [
    { $set: { metadata: objectOrEmpty("metadata") } },
    { $set: Object.fromEntries(parents.map(parent => [parent, objectOrEmpty(parent)])) },
    { $set: Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, { $literal: value }])) }
  ]);
  if (!result.matchedCount) throw AppError.notFound("Conversation not found");
}
