import type { FastifyInstance, FastifyRequest } from "fastify";
import mongoose from "mongoose";
import { z } from "zod";

import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { ConversationModel } from "../models/conversation.model.js";
import { MessageModel } from "../models/message.model.js";
import { generateEvaReply } from "../services/companion.js";
import { getRelevantMemories, rememberConversationTurn } from "../services/companion-memory.js";
import { success } from "../utils/api-response.js";

type ConversationLike = {
  _id: { toString(): string };
  title: string;
  companionId: string;
  lastMessageAt: Date;
};

type MessageLike = {
  _id: { toString(): string };
  role: "user" | "assistant";
  content: string;
  createdAt: Date;
};

const conversationCreateSchema = z.object({
  title: z.string().trim().min(1).max(80).optional().default("Eva"),
  companionId: z.string().trim().min(1).max(80).optional().default("eva")
});

const messageCreateSchema = z.object({
  content: z.string().trim().min(1).max(4000),
  role: z.literal("user").optional().default("user"),
  companionId: z.string().trim().min(1).max(80).optional().default("eva")
});

export async function registerConversationRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const conversations = await ConversationModel.find({ userId: authed.auth.userId })
      .sort({ lastMessageAt: -1 })
      .limit(50)
      .lean<ConversationLike[]>();

    return success(conversations.map(serializeConversation));
  });

  app.post("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = conversationCreateSchema.parse(request.body);
    const conversation = await ConversationModel.create({
      userId: authed.auth.userId,
      title: body.title,
      companionId: body.companionId,
      lastMessageAt: new Date()
    });

    return success(serializeConversation(conversation.toObject() as ConversationLike));
  });

  app.get("/:conversationId/messages", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const conversationId = getConversationId(request);
    await ensureConversation(authed.auth.userId, conversationId);

    const messages = await MessageModel.find({
      userId: authed.auth.userId,
      conversationId
    })
      .sort({ createdAt: 1 })
      .limit(200)
      .lean<MessageLike[]>();

    return success({
      conversationId,
      messages: messages.map(serializeMessage)
    });
  });

  app.post("/:conversationId/messages", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const conversationId = getConversationId(request);
    await ensureConversation(authed.auth.userId, conversationId);
    const body = messageCreateSchema.parse(request.body);

    const recent = await MessageModel.find({
      userId: authed.auth.userId,
      conversationId
    })
      .sort({ createdAt: -1 })
      .limit(12)
      .lean<MessageLike[]>();
    const history = recent
      .reverse()
      .map((message) => ({
        role: message.role,
        content: message.content
      }));
    const memories = await getRelevantMemories(
      authed.auth.userId,
      body.companionId,
      body.content
    ).catch(() => []);

    const userMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "user",
      content: body.content,
      metadata: {
        companionId: body.companionId
      }
    });
    const reply = await generateEvaReply(body.content, history, memories);
    const assistantMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "assistant",
      content: reply,
      metadata: {
        companionId: body.companionId
      }
    });
    await rememberConversationTurn({
      userId: authed.auth.userId,
      conversationId,
      sourceMessageId: userMessage._id.toString(),
      companionId: body.companionId,
      userContent: body.content
    }).catch(() => undefined);

    await ConversationModel.findByIdAndUpdate(conversationId, {
      $set: {
        lastMessageAt: new Date(),
        companionId: body.companionId
      }
    });

    return success({
      conversationId,
      userMessage: serializeMessage(userMessage.toObject() as MessageLike),
      assistantMessage: serializeMessage(assistantMessage.toObject() as MessageLike),
      reply
    });
  });
}

async function ensureConversation(userId: string, conversationId: string): Promise<void> {
  if (!mongoose.Types.ObjectId.isValid(conversationId)) {
    throw AppError.notFound("Conversation not found");
  }
  const conversation = await ConversationModel.exists({
    _id: conversationId,
    userId
  });
  if (!conversation) {
    throw AppError.notFound("Conversation not found");
  }
}

function getConversationId(request: FastifyRequest): string {
  const params = request.params as { conversationId?: string };
  return params.conversationId ?? "";
}

function serializeConversation(conversation: ConversationLike) {
  return {
    id: conversation._id.toString(),
    title: conversation.title,
    companionId: conversation.companionId,
    lastMessageAt: conversation.lastMessageAt.toISOString()
  };
}

function serializeMessage(message: MessageLike) {
  return {
    id: message._id.toString(),
    role: message.role,
    content: message.content,
    createdAt: message.createdAt.toISOString()
  };
}
