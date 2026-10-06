import type { FastifyInstance, FastifyRequest } from "fastify";
import mongoose from "mongoose";
import { z } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { ConversationModel } from "../models/conversation.model.js";
import { MessageModel } from "../models/message.model.js";
import { contentViolatesGuardrails } from "../services/companion-guardrails.js";
import { generateEvaReply } from "../services/companion.js";
import { getCompanionPersona, getCompanionReplyStyle } from "../services/companion-personas.js";
import { getRelevantMemories, rememberConversationTurn } from "../services/companion-memory.js";
import { consumeMessageQuota, releaseMessageQuota } from "../services/message-quota.js";
import { success } from "../utils/api-response.js";
import { serializeMessage, type MessageLike } from "../utils/message-response.js";
import { getPrivateMediaReference } from "../services/media-storage.js";
import { notifyCompanionReply } from "../services/reply-notifications.js";

type ConversationLike = {
  _id: { toString(): string };
  title: string;
  companionId: string;
  lastMessageAt: Date;
  metadata?: unknown;
};

const conversationCreateSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  companionId: z.string().trim().min(1).max(80).optional().default("eva"),
  personalityMode: z.string().trim().min(1).max(40).optional().default("natural"),
  personalityPrompt: z.string().trim().max(1000).optional(),
  companionContext: z.unknown().optional()
});

const messageCreateSchema = z.object({
  mediaId: z.string().regex(/^[a-f0-9]{24}$/i).optional(),
  content: z.string().trim().min(1).max(4000),
  role: z.literal("user").optional().default("user"),
  companionId: z.string().trim().min(1).max(80).optional().default("eva"),
  personalityMode: z.string().trim().min(1).max(40).optional().default("natural"),
  personalityPrompt: z.string().trim().max(1000).optional(),
  companionContext: z.unknown().optional()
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
    const companion = getCompanionPersona(body.companionId);
    const replyStyle = getCompanionReplyStyle(body.personalityMode);
    const conversation = await ConversationModel.create({
      userId: authed.auth.userId,
      title: body.title ?? companion.name,
      companionId: companion.id,
      lastMessageAt: new Date(),
      metadata: {
        replyStyle: serializeReplyStyle(replyStyle)
      }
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
      .sort({ createdAt: -1, _id: -1 })
      .limit(200)
      .lean<MessageLike[]>();

    return success({
      conversationId,
      messages: messages.reverse().map(serializeMessage)
    });
  });

  app.post("/:conversationId/messages", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const conversationId = getConversationId(request);
    const body = messageCreateSchema.parse(request.body);
    const conversation = await ensureConversation(authed.auth.userId, conversationId);
    const requestedCompanion = getCompanionPersona(body.companionId);
    const replyStyle = getCompanionReplyStyle(body.personalityMode);
    if (conversation.companionId !== requestedCompanion.id) {
      const conversationCompanion = getCompanionPersona(conversation.companionId);
      throw AppError.badRequest(
        `This conversation belongs to ${conversationCompanion.name}. Start a new chat to switch companions.`
      );
    }
    const companionId = conversation.companionId;
    const attachment = body.mediaId ? await getPrivateMediaReference(authed.auth.userId, body.mediaId) : undefined;
    if (attachment && !attachment.mimeType.startsWith("image/")) throw AppError.badRequest("Only image attachments are supported");
    const useMemory = !contentViolatesGuardrails(body.content);
    const usage = await consumeMessageQuota(authed.auth.userId);

    const recent = await MessageModel.find({
      userId: authed.auth.userId,
      conversationId
    })
      .sort({ createdAt: -1 })
      .limit(env.AI_HISTORY_MESSAGES)
      .lean<MessageLike[]>();
    const history = recent
      .reverse()
      .map((message) => ({
        role: message.role,
        content: message.content
      }));
    const memories = useMemory
      ? await getRelevantMemories(
          authed.auth.userId,
          companionId,
          body.content
        ).catch(() => [])
      : [];

    let reply: string;
    try {
      reply = await generateEvaReply(
        body.content,
        history,
        memories,
        companionId,
        replyStyle.id,
        authed.auth.user?.name
      );
    } catch (error) {
      await releaseMessageQuota(authed.auth.userId, usage).catch((refundError: unknown) => {
        request.log.error({ err: refundError }, "Failed to restore message quota after AI failure");
      });
      throw error;
    }
    const userMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "user",
      content: body.content,
      metadata: {
        ...(attachment ? { kind: "image", media: attachment } : {}),
        companionId,
        replyStyle: serializeReplyStyle(replyStyle)
      }
    });
    const assistantMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "assistant",
      content: reply,
      metadata: {
        companionId,
        replyStyle: serializeReplyStyle(replyStyle)
      }
    });
    if (useMemory) {
      await rememberConversationTurn({
        userId: authed.auth.userId,
        conversationId,
        sourceMessageId: userMessage._id.toString(),
        companionId,
        userContent: body.content
      }).catch(() => undefined);
    }

    await ConversationModel.findByIdAndUpdate(conversationId, {
      $set: {
        lastMessageAt: new Date(),
        "metadata.replyStyle": serializeReplyStyle(replyStyle)
      }
    });

    await notifyCompanionReply({ userId: authed.auth.userId, conversationId, companionId,
      messageId: assistantMessage._id.toString(), content: reply }, request.log);

    return success({
      conversationId,
      userMessage: serializeMessage(userMessage.toObject() as MessageLike),
      assistantMessage: serializeMessage(assistantMessage.toObject() as MessageLike),
      reply,
      usage
    });
  });
}

async function ensureConversation(userId: string, conversationId: string): Promise<ConversationLike> {
  if (!mongoose.Types.ObjectId.isValid(conversationId)) {
    throw AppError.notFound("Conversation not found");
  }
  const conversation = await ConversationModel.findOne({
    _id: conversationId,
    userId
  }).lean<ConversationLike | null>();
  if (!conversation) {
    throw AppError.notFound("Conversation not found");
  }
  return conversation;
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
    lastMessageAt: conversation.lastMessageAt.toISOString(),
    metadata: conversation.metadata ?? {}
  };
}

function serializeReplyStyle(replyStyle: ReturnType<typeof getCompanionReplyStyle>) {
  return {
    id: replyStyle.id,
    label: replyStyle.label
  };
}
