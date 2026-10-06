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
import { synthesizeCompanionSpeech, transcribeUserAudio } from "../services/speech.js";
import { success } from "../utils/api-response.js";
import { decodeMedia, savePrivateMedia, deletePrivateMedia } from "../services/media-storage.js";
import { serializeMessage, type MessageLike } from "../utils/message-response.js";
import { notifyCompanionReply } from "../services/reply-notifications.js";

type ConversationLike = {
  _id: { toString(): string };
  companionId: string;
};

const voiceChatSchema = z.object({
  conversationId: z.string().trim().optional().default(""),
  companionId: z.string().trim().min(1).max(80).optional().default("eva"),
  personalityMode: z.string().trim().min(1).max(40).optional().default("natural"),
  personalityPrompt: z.string().trim().max(1000).optional(),
  companionContext: z.unknown().optional(),
  audioBase64: z.string().trim().min(1),
  mimeType: z.string().trim().min(1).max(80).optional().default("audio/mp4")
});

export async function registerVoiceRoutes(app: FastifyInstance): Promise<void> {
  app.post("/chat", { bodyLimit: Math.ceil(env.MEDIA_MAX_BYTES * 4 / 3) + 65536 }, async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = voiceChatSchema.parse(request.body);
    if (env.MEDIA_STORAGE_ENABLED) decodeMedia(body.audioBase64, body.mimeType);
    const replyStyle = getCompanionReplyStyle(body.personalityMode);
    const transcription = await transcribeUserAudio(body.audioBase64, body.mimeType);
    const conversationId = body.conversationId
      ? await ensureConversation(authed.auth.userId, body.conversationId, body.companionId)
      : await createConversation(authed.auth.userId, body.companionId, replyStyle.id);
    const companionId = getCompanionPersona(body.companionId).id;
    const useMemory = !contentViolatesGuardrails(transcription.transcript);
    const usage = await consumeMessageQuota(authed.auth.userId);

    const recent = await MessageModel.find({
      userId: authed.auth.userId,
      conversationId
    })
      .sort({ createdAt: -1 })
      .limit(env.AI_HISTORY_MESSAGES)
      .lean<MessageLike[]>();
    const history = recent.reverse().map((message) => ({
      role: message.role,
      content: message.content
    }));
    const memories = useMemory
      ? await getRelevantMemories(
          authed.auth.userId,
          companionId,
          transcription.transcript
        ).catch(() => [])
      : [];

    let reply: string;
    let speech: Awaited<ReturnType<typeof synthesizeCompanionSpeech>>;
    const media: Awaited<ReturnType<typeof savePrivateMedia>>[] = [];
    try {
      reply = await generateEvaReply(
        transcription.transcript,
        history,
        memories,
        companionId,
        replyStyle.id,
        authed.auth.user?.name
      );
      speech = await synthesizeCompanionSpeech(reply);
      if (env.MEDIA_STORAGE_ENABLED) {
        media.push(await savePrivateMedia(authed.auth.userId, body.audioBase64, body.mimeType));
        media.push(await savePrivateMedia(authed.auth.userId, speech.audioBase64, speech.mimeType));
      }
    } catch (error) {
      await Promise.all(media.map(item => deletePrivateMedia(authed.auth.userId, item.id).catch(() => undefined)));
      await releaseMessageQuota(authed.auth.userId, usage).catch((refundError: unknown) => {
        request.log.error({ err: refundError }, "Failed to restore message quota after AI failure");
      });
      throw error;
    }
    const userMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "user",
      content: transcription.transcript,
      metadata: {
        kind: "voice",
        ...(media[0] ? { media: media[0] } : {}),
        companionId,
        replyStyle: serializeReplyStyle(replyStyle),
        mimeType: body.mimeType,
        languageCode: transcription.languageCode,
        sarvamRequestId: transcription.requestId
      }
    });
    const assistantMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "assistant",
      content: reply,
      metadata: {
        kind: "voice-reply",
        ...(media[1] ? { media: media[1] } : {}),
        companionId,
        replyStyle: serializeReplyStyle(replyStyle),
        audioMimeType: speech.mimeType,
        sarvamRequestId: speech.requestId
      }
    });
    if (useMemory) {
      await rememberConversationTurn({
        userId: authed.auth.userId,
        conversationId,
        sourceMessageId: userMessage._id.toString(),
        companionId,
        userContent: transcription.transcript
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
      transcript: transcription.transcript,
      transcriptLanguageCode: transcription.languageCode,
      reply,
      audio: {
        base64: speech.audioBase64,
        ...(media[1] ? { media: media[1] } : {}),
        mimeType: speech.mimeType
      },
      userMessage: serializeMessage(userMessage.toObject() as MessageLike),
      assistantMessage: serializeMessage(assistantMessage.toObject() as MessageLike),
      usage
    });
  });
}

async function createConversation(
  userId: string,
  companionId: string,
  personalityMode: string
): Promise<string> {
  const companion = getCompanionPersona(companionId);
  const replyStyle = getCompanionReplyStyle(personalityMode);
  const conversation = await ConversationModel.create({
    userId,
    title: companion.name,
    companionId: companion.id,
    lastMessageAt: new Date(),
    metadata: {
      replyStyle: serializeReplyStyle(replyStyle)
    }
  });
  return conversation._id.toString();
}

async function ensureConversation(
  userId: string,
  conversationId: string,
  requestedCompanionId: string
): Promise<string> {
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
  const requestedCompanion = getCompanionPersona(requestedCompanionId);
  if (conversation.companionId !== requestedCompanion.id) {
    const conversationCompanion = getCompanionPersona(conversation.companionId);
    throw AppError.badRequest(
      `This conversation belongs to ${conversationCompanion.name}. Start a new chat to switch companions.`
    );
  }
  return conversationId;
}

function serializeReplyStyle(replyStyle: ReturnType<typeof getCompanionReplyStyle>) {
  return {
    id: replyStyle.id,
    label: replyStyle.label
  };
}
