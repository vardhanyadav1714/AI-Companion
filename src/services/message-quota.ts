import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { SubscriptionModel } from "../models/subscription.model.js";
import { UserModel } from "../models/user.model.js";
import { ageFromDate } from "./users.js";
import { fairUsePolicy, reservePremiumMessage, releasePremiumMessage } from "./fair-use.js";
import { subscriptionsServiceEnabled, subscriptionRequest, type Entitlement } from "./subscriptions-client.js";

export type MessageQuotaOverview = {
  premium: boolean;
  freeUsed: number;
  freeLimit: number;
  /** null when premium or message limits are disabled. */
  freeRemaining: number | null;
  freeVoiceRemaining?: number | null;
  fairUse?: ReturnType<typeof fairUsePolicy>;
  premiumUsageDay?: string;
};

export type MessageQuotaConsumeResult = MessageQuotaOverview & {
  allowed: boolean;
};

export async function getQuotaOverview(userId: string): Promise<MessageQuotaOverview> {
  const premium = await isPremiumActive(userId);
  const user = await UserModel.findById(userId)
    .select("freeMessagesUsed freeVoiceNotesUsed")
    .lean<{ freeMessagesUsed?: number; freeVoiceNotesUsed?: number } | null>();
  const freeUsed = user?.freeMessagesUsed ?? 0;

  return {
    premium,
    fairUse: fairUsePolicy(premium),
    freeVoiceRemaining: premium ? null : Math.max(0, 1 - (user?.freeVoiceNotesUsed ?? 0)),
    freeUsed,
    freeLimit: env.FREE_MESSAGE_LIMIT,
    freeRemaining: premium || !env.MESSAGE_LIMIT_ENABLED ? null : Math.max(0, env.FREE_MESSAGE_LIMIT - freeUsed)
  };
}

/**
 * Consumes one free message slot for non-premium users. Throws a 402 when the
 * free limit is exhausted. Premium turns reserve a separate daily allowance.
 */
export async function consumeMessageQuota(userId: string): Promise<MessageQuotaOverview> {
  await ensureAdultUser(userId);

  if (!env.MESSAGE_LIMIT_ENABLED) {
    return { premium: false, freeUsed: 0, freeLimit: env.FREE_MESSAGE_LIMIT, freeRemaining: null };
  }

  if (await isPremiumActive(userId)) {
    const premiumUsageDay = await reservePremiumMessage(userId);
    return {
      premium: true,
      premiumUsageDay,
      fairUse: fairUsePolicy(true),
      freeUsed: 0,
      freeLimit: env.FREE_MESSAGE_LIMIT,
      freeRemaining: null
    };
  }

  const claim = await UserModel.findOneAndUpdate(
    {
      _id: userId,
      $expr: { $lt: [{ $ifNull: ["$freeMessagesUsed", 0] }, env.FREE_MESSAGE_LIMIT] }
    },
    // Legacy accounts may predate this field. Normalize and increment in one
    // atomic update so the display and enforcement both treat missing as zero.
    [{ $set: { freeMessagesUsed: { $add: [{ $ifNull: ["$freeMessagesUsed", 0] }, 1] } } }],
    { new: true, projection: { freeMessagesUsed: 1 } }
  ).lean<{ freeMessagesUsed: number } | null>();
  if (!claim) {
    throw AppError.messageLimitReached(env.FREE_MESSAGE_LIMIT);
  }

  const freeUsed = claim.freeMessagesUsed;

  return {
    premium: false,
    freeUsed,
    freeLimit: env.FREE_MESSAGE_LIMIT,
    freeRemaining: Math.max(0, env.FREE_MESSAGE_LIMIT - freeUsed)
  };
}

export async function releaseMessageQuota(userId: string, usage: MessageQuotaOverview): Promise<void> {
  if (usage.premium && usage.premiumUsageDay) {
    await releasePremiumMessage(userId, usage.premiumUsageDay);
    return;
  }
  if (usage.premium || usage.freeRemaining === null) return;
  await UserModel.updateOne(
    { _id: userId, freeMessagesUsed: { $gt: 0 } },
    { $inc: { freeMessagesUsed: -1 } }
  );
}

export async function isPremiumActive(userId: string): Promise<boolean> {
  if (subscriptionsServiceEnabled()) {
    return (await subscriptionRequest<Entitlement>(`/subscriptions/${encodeURIComponent(userId)}`)).active;
  }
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

/**
 * Client onboarding is not an authorization boundary.
 */
export async function ensureAdultUser(userId: string): Promise<void> {
  const user = await UserModel.findById(userId)
    .select("dateOfBirth")
    .lean<{ dateOfBirth?: Date | null } | null>();
  const dateOfBirth = user?.dateOfBirth;
  if (!dateOfBirth) throw new AppError("Complete your birthday before chatting or subscribing.", "ONBOARDING_REQUIRED", 403);
  if (!Number.isFinite(new Date(dateOfBirth).getTime())) throw AppError.ageRestricted(env.MINIMUM_USER_AGE);

  if (ageFromDate(new Date(dateOfBirth)) < env.MINIMUM_USER_AGE) {
    throw AppError.ageRestricted(env.MINIMUM_USER_AGE);
  }
}
