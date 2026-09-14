import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { SubscriptionModel } from "../models/subscription.model.js";
import { UserModel } from "../models/user.model.js";

export type MessageQuotaOverview = {
  premium: boolean;
  freeUsed: number;
  freeLimit: number;
  /** null when the user is premium (unlimited). */
  freeRemaining: number | null;
};

export type MessageQuotaConsumeResult = MessageQuotaOverview & {
  allowed: boolean;
};

export async function getQuotaOverview(userId: string): Promise<MessageQuotaOverview> {
  const premium = await isPremiumActive(userId);
  const user = await UserModel.findById(userId)
    .select("freeMessagesUsed")
    .lean<{ freeMessagesUsed?: number } | null>();
  const freeUsed = user?.freeMessagesUsed ?? 0;

  return {
    premium,
    freeUsed,
    freeLimit: env.FREE_MESSAGE_LIMIT,
    freeRemaining: premium ? null : Math.max(0, env.FREE_MESSAGE_LIMIT - freeUsed)
  };
}

/**
 * Consumes one free message slot for non-premium users. Throws a 402 when the
 * free limit is exhausted. Premium users always pass without consuming.
 */
export async function consumeMessageQuota(userId: string): Promise<MessageQuotaOverview> {
  if (await isPremiumActive(userId)) {
    return {
      premium: true,
      freeUsed: 0,
      freeLimit: env.FREE_MESSAGE_LIMIT,
      freeRemaining: null
    };
  }

  const claim = await UserModel.updateOne(
    { _id: userId, freeMessagesUsed: { $lt: env.FREE_MESSAGE_LIMIT } },
    { $inc: { freeMessagesUsed: 1 } }
  );
  if (!claim.modifiedCount) {
    throw AppError.messageLimitReached(env.FREE_MESSAGE_LIMIT);
  }

  const freeUsed = (await UserModel.findById(userId)
    .select("freeMessagesUsed")
    .lean<{ freeMessagesUsed?: number } | null>())?.freeMessagesUsed ?? env.FREE_MESSAGE_LIMIT;

  return {
    premium: false,
    freeUsed,
    freeLimit: env.FREE_MESSAGE_LIMIT,
    freeRemaining: Math.max(0, env.FREE_MESSAGE_LIMIT - freeUsed)
  };
}

export async function isPremiumActive(userId: string): Promise<boolean> {
  const subscription = await SubscriptionModel.findOne({ userId, active: true })
    .sort({ updatedAt: -1 })
    .lean<{ currentEnd?: Date | null } | null>();
  if (!subscription) return false;

  // An entitlement whose recorded end has passed is stale until the next sync.
  if (subscription.currentEnd && subscription.currentEnd.getTime() < Date.now()) {
    return false;
  }
  return true;
}
