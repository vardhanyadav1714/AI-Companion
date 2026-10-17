import { AppError } from "../errors/app-error.js";
import { SubscriptionModel } from "../models/subscription.model.js";
import { subscriptionRequest, subscriptionsServiceEnabled, type Entitlement } from "./subscriptions-client.js";
import { createHash } from "node:crypto";

export async function getVoiceBillingPeriod(userId: string): Promise<{ cycleId: string; endsAt: Date }> {
  let active: boolean;
  let end: string | Date | null | undefined;
  let cycleId: string | null | undefined;
  if (subscriptionsServiceEnabled()) {
    const entitlement = await subscriptionRequest<Entitlement>(`/subscriptions/${encodeURIComponent(userId)}`);
    active = entitlement.active;
    end = entitlement.currentEnd;
    cycleId = entitlement.voiceCycleId;
  } else {
    const subscription = await SubscriptionModel.findOne({ userId, active: true }).sort({ currentEnd: -1 }).lean();
    active = Boolean(subscription?.active);
    end = subscription?.currentEnd;
    cycleId = subscription?.voiceCycleId;
    if (!cycleId && subscription?.provider === "razorpay" && subscription.currentStart && subscription.providerSubscriptionId) {
      cycleId = createHash("sha256").update(JSON.stringify([subscription.provider, subscription.providerSubscriptionId, subscription.currentStart.toISOString()])).digest("hex");
    }
  }
  const endsAt = end ? new Date(end) : new Date(NaN);
  if (!active || !Number.isFinite(endsAt.getTime()) || endsAt.getTime() <= Date.now()) {
    throw new AppError("An active paid billing period is required for Premium voice notes.", "VOICE_LIMIT_REACHED", 429);
  }
  if (!cycleId || !/^[a-f0-9]{64}$/.test(cycleId)) {
    throw AppError.serviceUnavailable("Your voice allowance could not be verified. Refresh your subscription and try again.");
  }
  return { cycleId, endsAt };
}
