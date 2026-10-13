import type { FastifyBaseLogger } from "fastify";
import { MessageModel } from "../models/message.model.js";
import { getCompanionPersona } from "./companion-personas.js";
import { resolveCompanion } from "./custom-companions.js";
import { sendPushToUser, pushErrorCode, type PushSendResult } from "./notifications.js";

export async function notifyCompanionReply(input: {
  userId: string; conversationId: string; companionId: string; messageId: string; content: string;
}, logger: Pick<FastifyBaseLogger, "info" | "warn">): Promise<void> {
  let delivery: PushSendResult;
  try {
    delivery = await sendPushToUser(input.userId, {
      title: (input.companionId.startsWith("custom_") ? await resolveCompanion(input.userId, input.companionId, true) : getCompanionPersona(input.companionId)).name, body: input.content.slice(0, 400)
    }, { kind: "reply", conversationId: input.conversationId, companionId: input.companionId, messageId: input.messageId });
  } catch (error) {
    delivery = { sent: 0, failed: 1, prunedTokens: 0, errorCodes: [pushErrorCode(error)] };
  }
  const status = delivery.sent > 0 ? "accepted" : delivery.failed > 0 ? "failed" : "no-devices";
  logger.info({ status, pushSent: delivery.sent, pushFailed: delivery.failed, pushErrorCodes: delivery.errorCodes ?? [] }, "Companion reply push attempted");
  try {
    await MessageModel.updateOne({ _id: input.messageId, userId: input.userId }, { $set: { "metadata.push": {
      status, sent: delivery.sent, failed: delivery.failed, errorCodes: delivery.errorCodes ?? [], attemptedAt: new Date()
    } } });
  } catch {
    logger.warn({ code: "push/audit-update-failed" }, "Could not store reply push status");
  }
}
