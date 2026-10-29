import type { FastifyBaseLogger } from "fastify";

import { AppError } from "../errors/app-error.js";
import { ConversationModel } from "../models/conversation.model.js";
import { DeviceTokenModel } from "../models/device-token.model.js";
import { EmailCodeModel } from "../models/email-code.model.js";
import { MessageModel } from "../models/message.model.js";
import { ChatRequestModel } from "../models/chat-request.model.js";
import { MobileAuthCodeModel } from "../models/mobile-auth-code.model.js";
import { ReportModel } from "../models/report.model.js";
import { SubscriptionModel } from "../models/subscription.model.js";
import { UserModel, type UserDocument } from "../models/user.model.js";
import { UserProfileModel } from "../models/user-profile.model.js";
import { companionPersonas } from "./companion-personas.js";
import { deleteMemoriesForUser } from "./companion-memory.js";
import { deleteMediaForUser } from "./media-storage.js";
import { AuthSessionModel } from "../models/auth-session.model.js";
import { UserOperationModel } from "../models/user-operation.model.js";
import { CustomCompanionModel } from "../models/custom-companion.model.js";
import { recordDeletionForRecovery } from "./recovery-journal.js";

export type AccountDeletionResult = {
  userId: string;
  email: string;
  deleted: {
    user: number;
    conversations: number;
    messages: number;
    memories: number;
    reports: number;
    subscriptions: number;
    emailCodes: number;
    mobileAuthCodes: number;
    deviceTokens: number;
    externalMemories: number;
  };
};

export async function deleteAccountData(
  userId: string,
  logger?: FastifyBaseLogger
): Promise<AccountDeletionResult> {
  const user = await UserModel.findById(userId).lean<UserDocument>();
  if (!user) {
    throw AppError.notFound("Account not found or already deleted");
  }
  // Disable new sessions and authenticated writes before cross-service cleanup.
  await UserModel.updateOne({ _id: userId }, { $set: { deletionRequestedAt: new Date() } });
  await AuthSessionModel.deleteMany({ userId });
  await recordDeletionForRecovery(userId);
  if (await UserOperationModel.exists({ userId, expiresAt: { $gt: new Date() } })) {
    throw AppError.serviceUnavailable("Your account is blocked for deletion. A previous request is finishing; please retry deletion in a few minutes.");
  }

  const companionIds = await companionIdsForUser(userId);
  await deleteMediaForUser(userId);
  const memoryResult = await deleteMemoriesForUser(userId, companionIds);
  if (memoryResult.external.attempted && memoryResult.external.failed > 0) {
    logger?.warn(
      {
        userId,
        externalMemoryDeleted: memoryResult.external.deleted,
        externalMemoryFailed: memoryResult.external.failed
      },
      "Account deletion stopped because external memory cleanup failed"
    );
    throw AppError.serviceUnavailable(
      "Could not delete all memory data right now. Please try again in a few minutes."
    );
  }

  const [
    messageResult,
    conversationResult,
    reportResult,
    subscriptionResult,
    emailCodeResult,
    mobileAuthCodeResult,
    deviceTokenResult
  ] = await Promise.all([
    MessageModel.deleteMany({ userId }),
    ConversationModel.deleteMany({ userId }),
    ReportModel.deleteMany({ userId }),
    SubscriptionModel.deleteMany({ userId }),
    EmailCodeModel.deleteMany({ email: user.email }),
    MobileAuthCodeModel.deleteMany({ userId }),
    DeviceTokenModel.deleteMany({ userId })
  ]);

  await UserProfileModel.deleteMany({ userId });
  await CustomCompanionModel.deleteMany({ userId });
  await ChatRequestModel.deleteMany({ userId });
  await UserOperationModel.deleteMany({ userId });
  const userResult = await UserModel.deleteOne({ _id: userId });

  logger?.info(
    {
      userId,
      conversations: conversationResult.deletedCount ?? 0,
      messages: messageResult.deletedCount ?? 0,
      memories: memoryResult.localDeleted,
      externalMemories: memoryResult.external.deleted,
      deviceTokens: deviceTokenResult.deletedCount ?? 0
    },
    "Deleted Eva account and associated backend data"
  );

  return {
    userId,
    email: user.email,
    deleted: {
      user: userResult.deletedCount ?? 0,
      conversations: conversationResult.deletedCount ?? 0,
      messages: messageResult.deletedCount ?? 0,
      memories: memoryResult.localDeleted,
      reports: reportResult.deletedCount ?? 0,
      subscriptions: subscriptionResult.deletedCount ?? 0,
      emailCodes: emailCodeResult.deletedCount ?? 0,
      mobileAuthCodes: mobileAuthCodeResult.deletedCount ?? 0,
      deviceTokens: deviceTokenResult.deletedCount ?? 0,
      externalMemories: memoryResult.external.deleted
    }
  };
}

async function companionIdsForUser(userId: string): Promise<string[]> {
  const usedCompanionIds = await ConversationModel.distinct("companionId", { userId });
  return [
    ...new Set([
      ...companionPersonas.map((persona) => persona.id),
      ...usedCompanionIds.map((id) => String(id))
    ])
  ];
}
