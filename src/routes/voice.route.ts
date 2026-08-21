import type { FastifyInstance, FastifyRequest } from "fastify";
import mongoose from "mongoose";
import { z } from "zod";

import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { ConversationModel } from "../models/conversation.model.js";
import { MessageModel } from "../models/message.model.js";
import { generateEvaReply } from "../services/companion.js";
import { getRelevantMemories, rememberConversationTurn } from "../services/companion-memory.js";
import { synthesizeWithSarvam, transcribeWithSarvam } from "../services/sarvam.js";
import { success } from "../utils/api-response.js";

type MessageLike = {
  _id: { toString(): string };
  role: "user" | "assistant";
  content: string;
  createdAt: Date;
};

const voiceChatSchema = z.object({
  conversationId: z.string().trim().optional().default(""),
  companionId: z.string().trim().min(1).max(80).optional().default("eva"),
  audioBase64: z.string().trim().min(1),
  mimeType: z.string().trim().min(1).max(80).optional().default("audio/mp4")
});

export async function registerVoiceRoutes(app: FastifyInstance): Promise<void> {
  app.post("/chat", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = voiceChatSchema.parse(request.body);
    const transcription = await transcribeWithSarvam(body.audioBase64, body.mimeType);
    const conversationId = body.conversationId
      ? await ensureConversation(authed.auth.userId, body.conversationId)
      : await createConversation(authed.auth.userId, body.companionId);

    const recent = await MessageModel.find({
      userId: authed.auth.userId,
      conversationId
    })
      .sort({ createdAt: -1 })
      .limit(12)
      .lean<MessageLike[]>();
    const history = recent.reverse().map((message) => ({
      role: message.role,
      content: message.content
    }));
    const memories = await getRelevantMemories(
      authed.auth.userId,
      body.companionId,
      transcription.transcript
    ).catch(() => []);

    const userMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "user",
      content: transcription.transcript,
      metadata: {
        kind: "voice",
        companionId: body.companionId,
        mimeType: body.mimeType,
        languageCode: transcription.languageCode,
        sarvamRequestId: transcription.requestId
      }
    });
    const reply = await generateEvaReply(transcription.transcript, history, memories);
    const speech = await synthesizeWithSarvam(reply);
    const assistantMessage = await MessageModel.create({
      userId: authed.auth.userId,
      conversationId,
      role: "assistant",
      content: reply,
      metadata: {
        kind: "voice-reply",
        companionId: body.companionId,
        audioMimeType: speech.mimeType,
        sarvamRequestId: speech.requestId
      }
    });
    await rememberConversationTurn({
      userId: authed.auth.userId,
      conversationId,
      sourceMessageId: userMessage._id.toString(),
      companionId: body.companionId,
      userContent: transcription.transcript
    }).catch(() => undefined);

    await ConversationModel.findByIdAndUpdate(conversationId, {
      $set: {
        lastMessageAt: new Date(),
        companionId: body.companionId
      }
    });

    return success({
      conversationId,
      transcript: transcription.transcript,
      transcriptLanguageCode: transcription.languageCode,
      reply,
      audio: {
        base64: speech.audioBase64,
        mimeType: speech.mimeType
      },
      userMessage: serializeMessage(userMessage.toObject() as MessageLike),
      assistantMessage: serializeMessage(assistantMessage.toObject() as MessageLike)
    });
  });
}

async function createConversation(userId: string, companionId: string): Promise<string> {
  const conversation = await ConversationModel.create({
    userId,
    title: "Eva",
    companionId,
    lastMessageAt: new Date()
  });
  return conversation._id.toString();
}

async function ensureConversation(userId: string, conversationId: string): Promise<string> {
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
  return conversationId;
}

function serializeMessage(message: MessageLike) {
  return {
    id: message._id.toString(),
    role: message.role,
    content: message.content,
    createdAt: message.createdAt.toISOString()
  };
}
