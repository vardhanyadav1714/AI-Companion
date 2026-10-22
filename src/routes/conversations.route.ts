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
import { readNamedFacts, extractNamedFacts } from "../services/conversation-facts.js";
import { readConversationPreferences, resolveConversationPreferences } from "../services/companion-prompt.js";
import { saveConversationContext } from "../services/conversation-context.js";
import { getCompanionReplyStyle } from "../services/companion-personas.js";
import { getRelevantMemories, rememberConversationTurn } from "../services/companion-memory.js";
import { withMessageQuota } from "../services/quota-turn.js";
import { success } from "../utils/api-response.js";
import { serializeMessage, type MessageLike } from "../utils/message-response.js";
import { getPrivateMediaReference } from "../services/media-storage.js";
import { notifyCompanionReply } from "../services/reply-notifications.js";
import { claimChatRequest, completeChatRequest } from "../services/chat-request.js";
import { resolveCompanion } from "../services/custom-companions.js";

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
  requestId: z.string().uuid().optional(),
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
    const companion = await resolveCompanion(authed.auth.userId, body.companionId);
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
    const requestedCompanion = await resolveCompanion(authed.auth.userId, body.companionId);
    const replyStyle = getCompanionReplyStyle(body.personalityMode);
    if (conversation.companionId !== requestedCompanion.id) {
      const conversationCompanion = await resolveCompanion(authed.auth.userId, conversation.companionId, true);
      throw AppError.badRequest(
        `This conversation belongs to ${conversationCompanion.name}. Start a new chat to switch companions.`
      );
    }
    const companionId = conversation.companionId;
    const savedPreferences = readConversationPreferences(conversation.metadata);
    const preferences = resolveConversationPreferences(body.content, savedPreferences);
    const claim = await claimChatRequest(authed.auth.userId, body.requestId, { conversationId, content: body.content,
      companionId, personalityMode: body.personalityMode, mediaId: body.mediaId });
    if (claim?.response) return success(claim.response);
    const attachment = body.mediaId ? await getPrivateMediaReference(authed.auth.userId, body.mediaId) : undefined;
    if (attachment && !attachment.mimeType.startsWith("image/")) throw AppError.badRequest("Only image attachments are supported");
    const useMemory = !contentViolatesGuardrails(body.content);
    const { usage, reply, userMessage, assistantMessage } = await withMessageQuota(authed.auth.userId, request.log, async (usage, onRollback) => {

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

    const reply = await generateEvaReply(
        body.content,
        history,
        memories,
        companionId,
        replyStyle.id,
        authed.auth.user?.name,
        requestedCompanion,
        usage => request.log.info({ aiUsage: usage }, "AI generation usage"),
        preferences,
        {...readNamedFacts(conversation.metadata), ...extractNamedFacts(body.content)}
      );
    const userMessageId = new mongoose.Types.ObjectId();
    onRollback(() => MessageModel.deleteOne({ _id: userMessageId, userId: authed.auth.userId }).exec());
    const userMessage = await MessageModel.create({
      _id: userMessageId,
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
    const assistantMessageId = new mongoose.Types.ObjectId();
    onRollback(() => MessageModel.deleteOne({ _id: assistantMessageId, userId: authed.auth.userId }).exec());
    const assistantMessage = await MessageModel.create({
      _id: assistantMessageId,
      userId: authed.auth.userId,
      conversationId,
      role: "assistant",
      content: reply,
      metadata: {
        companionId,
        replyStyle: serializeReplyStyle(replyStyle)
      }
    });
    await saveConversationContext(authed.auth.userId, conversationId, body.content, conversation.metadata, userMessage._id.toString());
    return { usage, reply, userMessage, assistantMessage };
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
    }).catch((err: unknown) => request.log.error({ err }, "Could not update conversation preview after saved reply"));

    const response = {
      conversationId,
      userMessage: serializeMessage(userMessage.toObject() as MessageLike),
      assistantMessage: serializeMessage(assistantMessage.toObject() as MessageLike),
      reply,
      usage
    };
    await completeChatRequest(claim?.id, response).catch((err: unknown) => request.log.error({ err }, "Could not save chat retry response"));
    await Promise.resolve().then(() => notifyCompanionReply({ userId: authed.auth.userId, conversationId, companionId,
      messageId: assistantMessage._id.toString(), content: reply }, request.log))
      .catch((err: unknown) => request.log.error({ err }, "Could not notify user after saved reply"));
    return success(response);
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
