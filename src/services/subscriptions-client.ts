import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { SubscriptionModel } from "../models/subscription.model.js";
import { getPremiumPlan } from "./razorpay-subscriptions.js";

export const subscriptionsServiceEnabled = () => Boolean(env.SUBSCRIPTIONS_SERVICE_URL);

export type Entitlement = {
  active: boolean; status: string; provider: string; providerSubscriptionId: string;
  planId: string; currentEnd: string | null;
};

export async function subscriptionRequest<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${env.SUBSCRIPTIONS_SERVICE_URL.replace(/\/$/, "")}/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "X-Subscriptions-Key": env.SUBSCRIPTIONS_SERVICE_API_KEY },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(20000)
  });
  const result = await response.json() as { success: boolean; data: T; error?: { message?: string } };
  if (!response.ok || !result.success) throw AppError.serviceUnavailable(result.error?.message || "Subscription service unavailable");
  return result.data;
}

export async function cacheEntitlement(userId: string, entitlement: Entitlement) {
  const plan = getPremiumPlan();
  if (entitlement.provider === "none") {
    await SubscriptionModel.updateMany({ userId }, { $set: { active: false } });
    return null;
  }
  return SubscriptionModel.findOneAndUpdate(
    { userId, provider: entitlement.provider, providerSubscriptionId: entitlement.providerSubscriptionId },
    { $set: {
      planId: entitlement.planId, planName: plan.name, amount: plan.amount, currency: plan.currency,
      active: entitlement.active, status: entitlement.status,
      currentEnd: entitlement.currentEnd ? new Date(entitlement.currentEnd) : null, lastSyncedAt: new Date()
    } }, { upsert: true, new: true }
  );
}
