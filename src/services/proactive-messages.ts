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
import { requestChatCompletion, type CompanionChatMessage, type AiUsageObserver } from "./companion.js";
import { boundedChatHistory } from "./chat-history.js";
import { buildUserPromptContext } from "./user-prompt-context.js";
import { buildNaturalConversationStyle } from "./conversation-style.js";
import {
  buildCompanionPersonaPrompt,
  getCompanionPersona,
  getCompanionReplyStyle
} from "./companion-personas.js";
import { buildNearestLanguageInstruction, inferResponseLanguageMode, replyMatchesLanguageMode, readConversationPreferences, type ConversationPreferences } from "./companion-prompt.js";
import { readNamedFacts, type NamedFacts } from "./conversation-facts.js";
import { sendPushToUser, pushErrorCode } from "./notifications.js";
import { beginUserOperation, finishUserOperation } from "./user-operation.js";

export const PROACTIVE_MESSAGE_KIND = "proactive";

export function userPausedConversation(content: string): boolean {
  return /\b(?:good\s*night|bye|goodbye|talk\s+(?:to\s+you\s+)?later|need\s+(?:some\s+)?space|(?:do\s+not|don't|dont|stop)\s+(?:send|sending|message|messaging|contact|contacting)|(?:do\s+not|don't|dont)\s+want\s+to\s+talk|going\s+to\s+sleep|baat\s+nahi\s+karni|abhi\s+baat\s+mat|baad\s+mein\s+baat|sone\s+ja\s+rah[ai]|(?:problem solved|all sorted|thats all|that's all)[,.!\s]+(?:thanks|thank you))\b/i.test(content)
    || /अभी बात नहीं करनी|बाद में बात|अभी मैसेज मत|இப்போது பேச வேண்டாம்|பிறகு பேசலாம்|ఇప్పుడు మాట్లాడవద్దు|తర్వాత మాట్లాడుదాం|এখন কথা বলতে চাই না|এখন মেসেজ কোরো না/u.test(content);
}

// Messages from the database arrive newest first. Do not keep nudging an unanswered check-in.
export function shouldSkipProactive(historyNewestFirst: MessageLike[]): boolean {
  for (const message of historyNewestFirst) {
    if (message.role === "user") return userPausedConversation(message.content);
    const metadata = message.metadata as { proactive?: boolean; kind?: string } | undefined;
    if (metadata?.proactive || metadata?.kind === PROACTIVE_MESSAGE_KIND) return true;
  }
  return true;
}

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
  if (conversation.companionId.startsWith("custom_")) return "skipped";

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
  if (recent.length === 0 || shouldSkipProactive(recent)) return "skipped";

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
    const companion = getCompanionPersona(conversation.companionId);
    const replyStyle = getCompanionReplyStyle(readReplyStyleId(conversation));
    const history: CompanionChatMessage[] = [...recent]
      .reverse()
      .map((message) => ({ role: message.role, content: message.content }));
    const lastUserMessage = recent.find((message) => message.role === "user");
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
      memories,
      preferences: readConversationPreferences(conversation.metadata),
      facts: readNamedFacts(conversation.metadata),
      onUsage: usage => logger.info({ aiUsage: usage }, "AI generation usage")
    });
    if (!content) {
      await UserModel.updateOne(
        { _id: userId, lastProactiveAt: now },
        user.lastProactiveAt
          ? { $set: { lastProactiveAt: user.lastProactiveAt } }
          : { $unset: { lastProactiveAt: 1 } }
      );
      return "skipped";
    }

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

export async function generateProactiveReply(input: {
  facts?: NamedFacts;
  preferences?: ConversationPreferences;
  onUsage?: AiUsageObserver;
  companionId: string;
  personalityMode: string;
  userName: string;
  inactiveHours: number;
  history: CompanionChatMessage[];
  memories: CompanionMemory[];
}): Promise<string | null> {
  const latestUser = [...input.history].reverse().find(message => message.role === "user");
  if (!latestUser || userPausedConversation(latestUser.content)) return null;
  if (isAiConfigured()) {
    const reply = await tryAiProactiveReply(input).catch(() => null);
    if (reply) return reply;
  }
  // Silence is preferable to a canned or wrong-language notification on provider failure.
  return null;
}

async function tryAiProactiveReply(input: {
  facts?: NamedFacts;
  preferences?: ConversationPreferences;
  onUsage?: AiUsageObserver;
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
    buildNaturalConversationStyle(),
    buildSafetySystemPrompt(),
    buildCompanionPersonaPrompt(input.companionId, input.personalityMode)
  ]
    .filter(Boolean)
    .join("\n\n");

  const task = [
    "Write ONE optional, low-pressure opening message that continues this specific conversation.",
    "Rules:",
    "- 1-2 short sentences, under 30 words total.",
    "- Sound like a real person checking in, not a notification, announcement or marketing copy.",
    "- Prefer one concrete thread from the user's recent messages that is still appropriate to revisit. Do not answer their last message a second time.",
    "- Do not assume an interview, trip, illness, or other event has happened or gone well. No reliable local time is supplied, so avoid morning/night greetings or claiming something happened today.",
    "- If there is no useful thread, a simple invitation is enough; do not always ask about their day. A question is optional. Do not use their name as a default greeting.",
    "- Do not mention how long they have been away, ask where they disappeared, express worry about their silence, or make them feel obliged to reply.",
    "- Do not claim you were waiting, missing them, watching them, or doing an offline activity. No invented shared memories or exaggerated intimacy.",
    "- Do not invent something you found, read, watched, bought, or plan to send. Do not promise a call, voice note, link, or future follow-up. Use only details already supplied in this conversation.",
    "- Return exactly SKIP if they asked for space, ended the chat, requested no check-ins, or there is no appropriate reason to interrupt. Do not reopen a sensitive disclosure just to increase engagement.",
    "- Do not mention that this message was scheduled, timed or automatic.",
    "- At most one emoji, only if it genuinely fits.",
    "- Match the language and script the user last used.",
    "Return only the message text."
  ].join("\n");

  const reply = await requestChatCompletion(
    [
      { role: "system", content: systemPrompt },
      ...(input.memories.length || Object.keys(input.facts ?? {}).length ? [{ role: "user" as const, content: buildUserPromptContext(undefined, input.memories, input.facts) }] : []),
      ...boundedChatHistory(input.history, env.AI_HISTORY_MESSAGES, env.AI_HISTORY_MAX_CHARACTERS),
      { role: "system", content: task },
      { role: "system", content: buildNearestLanguageInstruction(lastUserContent, input.history, undefined, input.preferences) }
    ],
    0.8, { purpose: "proactive", onUsage: input.onUsage }
  );

  if (!reply) return null;
  const cleaned = reply.replace(/^["'“”']+|["'“”']+$/g, "").trim();
  if (!cleaned || cleaned.length > MAX_PROACTIVE_REPLY_CHARS) return null;
  if (cleaned === "SKIP") return null;
  if (replyViolatesGuardrails(cleaned)) return null;
  const mode = inferResponseLanguageMode(lastUserContent, input.history, input.preferences?.language);
  if (!replyMatchesLanguageMode(cleaned, mode)) return null;
  const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  if (input.history.some(message => message.role === "assistant" && normalize(message.content) === normalize(cleaned))) return null;
  return cleaned;
}

function proactiveIdentityPrompt(): string {
  return [
    "You are an adult fictional companion inside the AI Companion app.",
    "You may gently reopen an existing chat, but the user never owes you attention or a response.",
    "Style: reply like a real chat partner, not a motivational poster. Stay warm, grounded and specific."
  ].join("\n");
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
