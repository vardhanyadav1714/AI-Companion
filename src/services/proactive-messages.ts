import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";
import { ConversationModel } from "../models/conversation.model.js";
import { DeviceTokenModel } from "../models/device-token.model.js";
import { MessageModel } from "../models/message.model.js";
import { UserModel } from "../models/user.model.js";
import {
  buildSafetySystemPrompt,
  replyViolatesGuardrails
} from "./companion-guardrails.js";
import {
  getRelevantMemories,
  type CompanionMemory
} from "./companion-memory.js";
import { requestChatCompletion, type CompanionChatMessage } from "./companion.js";
import { buildUserPromptContext } from "./user-prompt-context.js";
import {
  buildCompanionPersonaPrompt,
  getCompanionPersona,
  getCompanionReplyStyle
} from "./companion-personas.js";
import { buildNearestLanguageInstruction, inferResponseLanguage } from "./companion-prompt.js";
import { sendPushToUser, pushErrorCode } from "./notifications.js";
import { beginUserOperation, finishUserOperation } from "./user-operation.js";

export const PROACTIVE_MESSAGE_KIND = "proactive";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_PROACTIVE_REPLY_CHARS = 400;

type ConversationLike = {
  _id: { toString(): string };
  companionId: string;
  lastMessageAt: Date;
  metadata?: unknown;
};

type MessageLike = {
  role: "user" | "assistant";
  content: string;
  metadata?: unknown;
};

type UserLike = {
  _id: { toString(): string };
  name: string;
  preferredName?: string | null;
  lastProactiveAt?: Date | null;
  deletionRequestedAt?: Date | null;
};

export type ProactiveEligibilityInput = {
  lastMessageAt: Date;
  lastProactiveAt?: Date | null;
  now: Date;
  inactivityMs?: number;
  dailyLimitMs?: number;
  maxIdleMs?: number;
};

export type ProactiveEligibility = {
  eligible: boolean;
  reason: string;
};

export type ProactiveScanSummary = {
  enabled: boolean;
  candidates: number;
  eligible: number;
  sent: number;
  failed: number;
};

export function evaluateProactiveEligibility(
  input: ProactiveEligibilityInput
): ProactiveEligibility {
  const inactivityMs = input.inactivityMs ?? env.PROACTIVE_INACTIVITY_HOURS * HOUR_MS;
  const dailyLimitMs = input.dailyLimitMs ?? env.PROACTIVE_DAILY_LIMIT_HOURS * HOUR_MS;
  const maxIdleMs =
    input.maxIdleMs ??
    (env.PROACTIVE_MAX_IDLE_DAYS > 0 ? env.PROACTIVE_MAX_IDLE_DAYS * DAY_MS : Number.POSITIVE_INFINITY);

  const idleMs = input.now.getTime() - input.lastMessageAt.getTime();
  if (idleMs < inactivityMs) {
    return { eligible: false, reason: "not_inactive_long_enough" };
  }
  if (idleMs > maxIdleMs) {
    return { eligible: false, reason: "idle_too_long" };
  }
  if (input.lastProactiveAt && input.now.getTime() - input.lastProactiveAt.getTime() < dailyLimitMs) {
    return { eligible: false, reason: "daily_limit_not_reached" };
  }
  return { eligible: true, reason: "eligible" };
}

export async function runProactiveMessageScan(logger: FastifyBaseLogger): Promise<ProactiveScanSummary> {
  const summary: ProactiveScanSummary = {
    enabled: env.PROACTIVE_MESSAGES_ENABLED,
    candidates: 0,
    eligible: 0,
    sent: 0,
    failed: 0
  };

  if (!env.PROACTIVE_MESSAGES_ENABLED) return summary;

  const candidateIds = await DeviceTokenModel.distinct("userId").catch(() => []);
  summary.candidates = candidateIds.length;
  if (summary.candidates === 0) return summary;

  const now = new Date();
  // Rotate the scan window by day so every user eventually gets a turn
  // instead of the same first N device-token owners being scanned forever.
  const allUserIds = candidateIds.map(String);
  const rotation = allUserIds.length > env.PROACTIVE_MAX_PER_RUN
    ? Math.floor(now.getTime() / DAY_MS) % allUserIds.length
    : 0;
  const userIds = [
    ...allUserIds.slice(rotation),
    ...allUserIds.slice(0, rotation)
  ].slice(0, env.PROACTIVE_MAX_PER_RUN);

  for (const userId of userIds) {
    try {
      const outcome = await sendProactiveMessageToUser(userId, now, logger);
      if (outcome === "sent") {
        summary.eligible += 1;
        summary.sent += 1;
      } else if (outcome === "failed") {
        summary.eligible += 1;
        summary.failed += 1;
      }
    } catch (error) {
      logger.error({ err: error, userId }, "Proactive message scan step failed");
    }
  }

  return summary;
}

async function sendProactiveMessageToUser(
  userId: string,
  now: Date,
  logger: FastifyBaseLogger
): Promise<"sent" | "failed" | "skipped"> {
  const user = await UserModel.findById(userId).lean<UserLike | null>();
  if (!user || user.deletionRequestedAt) return "skipped";

  const conversation = await ConversationModel.findOne({ userId })
    .sort({ lastMessageAt: -1 })
    .lean<ConversationLike | null>();
  if (!conversation) return "skipped";

  const eligibility = evaluateProactiveEligibility({
    lastMessageAt: conversation.lastMessageAt,
    lastProactiveAt: user.lastProactiveAt ?? null,
    now
  });
  if (!eligibility.eligible) return "skipped";

  const recent = await MessageModel.find({ userId, conversationId: conversation._id })
    .sort({ createdAt: -1 })
    .limit(env.AI_HISTORY_MESSAGES)
    .lean<MessageLike[]>();
  if (recent.length === 0) return "skipped";

  // Claim the daily slot atomically so multiple instances cannot double-send.
  const dailyCutoff = new Date(now.getTime() - env.PROACTIVE_DAILY_LIMIT_HOURS * HOUR_MS);
  const claim = await UserModel.updateOne(
    {
      _id: userId,
      deletionRequestedAt: { $exists: false },
      $or: [
        { lastProactiveAt: { $exists: false } },
        { lastProactiveAt: null },
        { lastProactiveAt: { $lt: dailyCutoff } }
      ]
    },
    { $set: { lastProactiveAt: now } }
  );
  if (!claim.modifiedCount) return "skipped";

  const operationId = await beginUserOperation(userId);
  try {
    // Custom characters only reply to user-initiated chats; never use Eva's fallback persona.
    if (conversation.companionId.startsWith("custom_")) return "skipped";
    const companion = getCompanionPersona(conversation.companionId);
    const replyStyle = getCompanionReplyStyle(readReplyStyleId(conversation));
    const history: CompanionChatMessage[] = [...recent]
      .reverse()
      .map((message) => ({ role: message.role, content: message.content }));
    const lastUserMessage = [...recent].reverse().find((message) => message.role === "user");
    const userName = user.preferredName?.trim() || user.name;

    const memories = await getRelevantMemories(
      String(user._id),
      companion.id,
      lastUserMessage?.content ?? ""
    ).catch((): CompanionMemory[] => []);

    const content = await generateProactiveReply({
      companionId: companion.id,
      personalityMode: replyStyle.id,
      userName,
      inactiveHours: Math.round(elapsedHours(now, conversation.lastMessageAt)),
      history,
      memories
    });

    const message = await MessageModel.create({
      userId,
      conversationId: conversation._id,
      role: "assistant",
      content,
      metadata: {
        companionId: companion.id,
        replyStyle: { id: replyStyle.id, label: replyStyle.label },
        proactive: true,
        kind: PROACTIVE_MESSAGE_KIND
      }
    });

    await ConversationModel.findByIdAndUpdate(conversation._id, {
      $set: {
        lastMessageAt: now,
        "metadata.lastProactiveAt": now
      }
    });

    const push = await sendPushToUser(
      userId,
      { title: companion.name, body: content },
      {
        kind: PROACTIVE_MESSAGE_KIND,
        conversationId: conversation._id.toString(),
        companionId: companion.id,
        messageId: message._id.toString()
      }
    ).catch(error => ({ sent: 0, failed: 1, prunedTokens: 0, errorCodes: [pushErrorCode(error)] }));

    await MessageModel.updateOne({ _id: message._id, userId }, { $set: { "metadata.push": {
      status: push.sent > 0 ? "accepted" : "failed", sent: push.sent, failed: push.failed,
      errorCodes: push.errorCodes ?? [], attemptedAt: now
    } } }).catch(() => logger.warn({ code: "push/audit-update-failed" }, "Could not store proactive push delivery status"));

    logger.info(
      {
        userId,
        conversationId: conversation._id.toString(),
        companionId: companion.id,
        pushSent: push.sent,
        pushFailed: push.failed,
        pushErrorCodes: push.errorCodes ?? []
      },
      "Stored proactive companion message and attempted push"
    );

    return push.sent > 0 ? "sent" : "failed";
  } catch (error) {
    // Release the claimed daily slot so one transient LLM error does not
    // cost the user their check-in for the next PROACTIVE_DAILY_LIMIT_HOURS.
    await UserModel.updateOne(
      { _id: userId, lastProactiveAt: now },
      user.lastProactiveAt
        ? { $set: { lastProactiveAt: user.lastProactiveAt } }
        : { $unset: { lastProactiveAt: 1 } }
    ).catch(() => undefined);
    logger.error(
      { err: error, userId, conversationId: conversation._id.toString() },
      "Proactive message generation failed after daily slot was claimed"
    );
    return "failed";
  } finally {
    await finishUserOperation(operationId);
  }
}

async function generateProactiveReply(input: {
  companionId: string;
  personalityMode: string;
  userName: string;
  inactiveHours: number;
  history: CompanionChatMessage[];
  memories: CompanionMemory[];
}): Promise<string> {
  if (isAiConfigured()) {
    const reply = await tryAiProactiveReply(input).catch(() => null);
    if (reply) return reply;
  }
  return localProactiveReply(input.history, input.companionId);
}

async function tryAiProactiveReply(input: {
  companionId: string;
  personalityMode: string;
  userName: string;
  inactiveHours: number;
  history: CompanionChatMessage[];
  memories: CompanionMemory[];
}): Promise<string | null> {
  const lastUserContent =
    [...input.history].reverse().find((message) => message.role === "user")?.content ?? "";

  const systemPrompt = [
    proactiveIdentityPrompt(),
    buildSafetySystemPrompt(),
    buildCompanionPersonaPrompt(input.companionId, input.personalityMode)
  ]
    .filter(Boolean)
    .join("\n\n");

  const task = [
    `Context: The user has not messaged you for about ${input.inactiveHours} hours.`,
    "Write ONE short opening message from the companion to restart this chat naturally.",
    "Rules:",
    "- 1-2 short sentences, under 30 words total.",
    "- Sound like a real person checking in, not a notification, announcement or marketing copy.",
    "- Use the recent chat and memories when something specific fits; otherwise ask one light question about their day.",
    `- If one of your earlier check-ins already went unanswered, keep this one clearly different from the previous one.`,
    "- Do not mention that this message was scheduled, timed or automatic.",
    "- At most one emoji, only if it genuinely fits.",
    "- Match the language and script the user last used.",
    "Return only the message text."
  ].join("\n");

  const reply = await requestChatCompletion(
    [
      { role: "system", content: systemPrompt },
      ...(input.memories.length || input.userName.trim() ? [{ role: "user" as const, content: buildUserPromptContext(input.userName, input.memories) }] : []),
      ...input.history.slice(-env.AI_HISTORY_MESSAGES),
      { role: "system", content: buildNearestLanguageInstruction(lastUserContent, input.history) },
      { role: "user", content: task }
    ],
    0.8
  );

  if (!reply) return null;
  const cleaned = reply.replace(/^["'“”']+|["'“”']+$/g, "").trim();
  if (!cleaned || cleaned.length > MAX_PROACTIVE_REPLY_CHARS) return null;
  if (replyViolatesGuardrails(cleaned)) return null;
  return cleaned;
}

function proactiveIdentityPrompt(): string {
  return [
    "You are an adult fictional companion inside the AI Companion app.",
    "Right now you are starting the conversation yourself because the user has been away for a while.",
    "Style: reply like a real chat partner, not a motivational poster. Stay warm, grounded and specific."
  ].join("\n");
}

function localProactiveReply(history: CompanionChatMessage[], companionId: string): string {
  const persona = getCompanionPersona(companionId);
  const lastUserContent =
    [...history].reverse().find((message) => message.role === "user")?.content ?? "";
  const language = inferResponseLanguage(lastUserContent, history);
  const isHinglish = language.includes("Roman Hinglish");
  const isTamil = language.includes("Tamil");

  if (isTamil) {
    return pickByDay([
      "Innum konjam pesalama? Un day eppadi pocchu?",
      "Hey, romba neram aachu. Epdi irukke?",
      "Unnai yosichutu irundhen. Enna panre ippa?"
    ]);
  }
  if (isHinglish) {
    return pickByDay([
      `Hey, kaha ho itni der se? ${persona.name} ko tumhari yaad aa rahi thi.`,
      "Sab theek hai na? Din kaisa gaya aaj?",
      "Itni der se chill hai... ek chhoti si baat karo na?"
    ]);
  }
  return pickByDay([
    `Hey, you crossed my mind. How has your day been so far?`,
    "It got quiet in here. Tell me how you are doing?",
    `Just thinking about you. What is keeping you busy today?`
  ]);
}

function pickByDay(options: string[]): string {
  const dayIndex = Math.floor(Date.now() / DAY_MS);
  return options[dayIndex % options.length] ?? options[0] ?? "";
}

function readReplyStyleId(conversation: ConversationLike): string | undefined {
  const metadata = conversation.metadata as
    | { replyStyle?: { id?: string } | string }
    | null
    | undefined;
  const replyStyle = metadata?.replyStyle;
  if (typeof replyStyle === "string") return replyStyle;
  return replyStyle?.id;
}

function isAiConfigured(): boolean {
  return Boolean(env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL);
}

function elapsedHours(now: Date, from: Date): number {
  return Math.max(0, (now.getTime() - from.getTime()) / HOUR_MS);
}
