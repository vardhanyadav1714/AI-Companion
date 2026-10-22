import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { ConversationModel } from "../models/conversation.model.js";
import { saveConversationContext } from "./conversation-context.js";

let mongo: MongoMemoryServer;
const owner = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();
const source = new mongoose.Types.ObjectId().toString();

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: "7.0.14" } });
  await mongoose.connect(mongo.getUri(), { dbName: "context_regression" });
}, 120_000);
beforeEach(async () => { await ConversationModel.deleteMany({}); });
afterAll(async () => { await mongoose.disconnect(); await mongo?.stop(); });

it("persists corrections and preferences without replacing other metadata", async () => {
  const chat = await ConversationModel.create({ userId: owner, metadata: { replyStyle: { id: "natural" } } });
  const id = chat._id.toString();
  await saveConversationContext(owner, id, "No emojis. My dog's name is Momo", {}, source);
  const first = await ConversationModel.findById(id).lean();
  await saveConversationContext(owner, id, "Emojis are okay. My dog's name is Milo", first?.metadata, source);
  const saved = await ConversationModel.findById(id).lean();
  expect(saved?.metadata).toEqual({ replyStyle: { id: "natural" }, conversationPreferences: { noEmoji: false }, namedFacts: { dogName: { value: "Milo", sourceMessageId: source } } });
});

it("keeps simultaneous updates to different preference fields", async () => {
  const chat = await ConversationModel.create({ userId: owner });
  await Promise.all([
    saveConversationContext(owner, chat._id.toString(), "No emojis", {}, source),
    saveConversationContext(owner, chat._id.toString(), "No questions", {}, source)
  ]);
  expect((await ConversationModel.findById(chat._id).lean())?.metadata).toMatchObject({ conversationPreferences: { noEmoji: true, noQuestions: true } });
});

it("rejects writes by another account and writes after deletion", async () => {
  const chat = await ConversationModel.create({ userId: owner });
  await expect(saveConversationContext(other, chat._id.toString(), "No advice", {}, source)).rejects.toThrow("Conversation not found");
  await ConversationModel.deleteOne({ _id: chat._id, userId: owner });
  await expect(saveConversationContext(owner, chat._id.toString(), "No advice", {}, source)).rejects.toThrow("Conversation not found");
  expect(await ConversationModel.countDocuments()).toBe(0);
});

it.each([null, { conversationPreferences: null, namedFacts: null }, { conversationPreferences: "legacy", namedFacts: [] }])("handles legacy mixed metadata: %j", async metadata => {
  const chat = await ConversationModel.create({ userId: owner, metadata });
  await saveConversationContext(owner, chat._id.toString(), "No emojis. My dog's name is Milo", metadata, source);
  expect((await ConversationModel.findById(chat._id).lean())?.metadata).toMatchObject({ conversationPreferences: { noEmoji: true }, namedFacts: { dogName: { value: "Milo" } } });
});
