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
import { inferResponseLanguageMode, readConversationPreferences, resolveConversationPreferences } from "../services/companion-prompt.js";
import { saveConversationContext } from "../services/conversation-context.js";
import { getCompanionReplyStyle } from "../services/companion-personas.js";
import { getRelevantMemories, rememberConversationTurn } from "../services/companion-memory.js";
import { withMessageQuota } from "../services/quota-turn.js";
import { synthesizeCompanionSpeech, transcribeUserAudio } from "../services/speech.js";
import { success } from "../utils/api-response.js";
import { decodeMedia, savePrivateMedia, deletePrivateMedia } from "../services/media-storage.js";
import { serializeMessage, type MessageLike } from "../utils/message-response.js";
import { notifyCompanionReply } from "../services/reply-notifications.js";
import { validateVoiceDuration, reserveVoiceAllowance, releaseFreeVoiceAllowance, acquireVoiceLease } from "../services/voice-policy.js";
import { claimChatRequest, completeChatRequest } from "../services/chat-request.js";
import { ChatRequestModel } from "../models/chat-request.model.js";
import { reserveSpeechCharacters } from "../services/fair-use.js";
import { resolveCompanion } from "../services/custom-companions.js";

type ConversationLike = {
  _id: { toString(): string };
  companionId: string;
  metadata?: unknown;
};

const voiceChatSchema = z.object({
  requestId: z.string().uuid().optional(),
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
    if (!body.mimeType.startsWith("audio/")) throw AppError.badRequest("A voice message must contain audio");
    const bytes = decodeMedia(body.audioBase64, body.mimeType);
    const duration = await validateVoiceDuration(bytes, body.mimeType);
    const replyStyle = getCompanionReplyStyle(body.personalityMode);
    const existingConversation = body.conversationId
      ? await ensureConversation(authed.auth.userId, body.conversationId, body.companionId)
      : null;
    const companion = await resolveCompanion(authed.auth.userId, body.companionId);
    const companionId = companion.id;
    const claim = await claimChatRequest(authed.auth.userId, body.requestId, { kind: "voice", ...body });
    if (claim?.response) return claim.response;
    let releaseLease: (() => Promise<void>) | undefined;
    let speechStarted = false;
    try {
    releaseLease = await acquireVoiceLease(authed.auth.userId);
    const { conversationId, usage, reply, speech, media, userMessage, assistantMessage, transcription, useMemory } = await withMessageQuota(authed.auth.userId, request.log, async (usage, onRollback) => {
    // Reject exhausted accounts before making a billable speech request.
    await reserveVoiceAllowance(authed.auth.userId, usage.premium, duration);
    if (!usage.premium) onRollback(() => releaseFreeVoiceAllowance(authed.auth.userId));
    speechStarted = true;
    const transcription = await transcribeUserAudio(body.audioBase64, body.mimeType);
    const conversationId = existingConversation ? body.conversationId : await createConversation(authed.auth.userId, body.companionId, replyStyle.id);
    const preferences = resolveConversationPreferences(transcription.transcript, readConversationPreferences(existingConversation?.metadata));
    const useMemory = !contentViolatesGuardrails(transcription.transcript);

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

    const media: Awaited<ReturnType<typeof savePrivateMedia>>[] = [];
    const reply = await generateEvaReply(
        transcription.transcript,
        history,
        memories,
        companionId,
        replyStyle.id,
        authed.auth.user?.name,
        companion,
        usage => request.log.info({ aiUsage: usage }, "AI generation usage"),
        preferences,
        {...readNamedFacts(existingConversation?.metadata), ...extractNamedFacts(transcription.transcript)}
      );
    let speech: Awaited<ReturnType<typeof synthesizeCompanionSpeech>> | null = null;
    try {
      await reserveSpeechCharacters(authed.auth.userId, usage.premium, reply);
      speech = await synthesizeCompanionSpeech(reply, companionId, inferResponseLanguageMode(transcription.transcript, history, preferences.language));
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "SPEECH_LIMIT_REACHED") throw error;
    }
      if (env.MEDIA_STORAGE_ENABLED) {
        const userMedia = await savePrivateMedia(authed.auth.userId, body.audioBase64, body.mimeType);
        media.push(userMedia);
        onRollback(() => deletePrivateMedia(authed.auth.userId, userMedia.id));
        if (speech) {
          const assistantMedia = await savePrivateMedia(authed.auth.userId, speech.audioBase64, speech.mimeType);
          media.push(assistantMedia);
          onRollback(() => deletePrivateMedia(authed.auth.userId, assistantMedia.id));
        }
      }
    const userMessageId = new mongoose.Types.ObjectId();
    onRollback(() => MessageModel.deleteOne({ _id: userMessageId, userId: authed.auth.userId }).exec());
    const userMessage = await MessageModel.create({
      _id: userMessageId,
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
    const assistantMessageId = new mongoose.Types.ObjectId();
    onRollback(() => MessageModel.deleteOne({ _id: assistantMessageId, userId: authed.auth.userId }).exec());
    const assistantMessage = await MessageModel.create({
      _id: assistantMessageId,
      userId: authed.auth.userId,
      conversationId,
      role: "assistant",
      content: reply,
      metadata: {
        kind: speech ? "voice-reply" : "text",
        ...(media[1] ? { media: media[1] } : {}),
        companionId,
        replyStyle: serializeReplyStyle(replyStyle),
        ...(speech ? { audioMimeType: speech.mimeType, sarvamRequestId: speech.requestId } : { speechLimitReached: true })
      }
    });
    await saveConversationContext(authed.auth.userId, conversationId, transcription.transcript, existingConversation?.metadata, userMessage._id.toString());
    return { conversationId, usage, reply, speech, media, userMessage, assistantMessage, transcription, useMemory };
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
    }).catch((err: unknown) => request.log.error({ err }, "Could not update conversation preview after saved voice reply"));

    await Promise.resolve().then(() => notifyCompanionReply({ userId: authed.auth.userId, conversationId, companionId,
      messageId: assistantMessage._id.toString(), content: reply }, request.log))
      .catch((err: unknown) => request.log.error({ err }, "Could not notify user after saved voice reply"));

    const response = success({
      conversationId,
      transcript: transcription.transcript,
      transcriptLanguageCode: transcription.languageCode,
      reply,
      speechLimitReached: !speech,
      audio: speech ? {
        base64: speech.audioBase64,
        ...(media[1] ? { media: media[1] } : {}),
        mimeType: speech.mimeType
      } : null,
      userMessage: serializeMessage(userMessage.toObject() as MessageLike),
      assistantMessage: serializeMessage(assistantMessage.toObject() as MessageLike),
      usage: { ...usage, freeVoiceRemaining: usage.premium ? null : 0 }
    });
    await completeChatRequest(claim?.id, response);
    return response;
    } catch (error) {
      // Pre-provider failures can retry safely. Ambiguous paid failures stay claimed.
      if (!speechStarted && claim?.id) await ChatRequestModel.deleteOne({ _id: claim.id, userId: authed.auth.userId });
      throw error;
    } finally {
      await releaseLease?.().catch((error: unknown) => request.log.error({ err: error }, "Could not release voice lease"));
    }
  });
}

async function createConversation(
  userId: string,
  companionId: string,
  personalityMode: string
): Promise<string> {
  const companion = await resolveCompanion(userId, companionId);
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
): Promise<ConversationLike> {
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
  const requestedCompanion = await resolveCompanion(userId, requestedCompanionId);
  if (conversation.companionId !== requestedCompanion.id) {
    const conversationCompanion = await resolveCompanion(userId, conversation.companionId, true);
    throw AppError.badRequest(
      `This conversation belongs to ${conversationCompanion.name}. Start a new chat to switch companions.`
    );
  }
  return conversation;
}

function serializeReplyStyle(replyStyle: ReturnType<typeof getCompanionReplyStyle>) {
  return {
    id: replyStyle.id,
    label: replyStyle.label
  };
}
