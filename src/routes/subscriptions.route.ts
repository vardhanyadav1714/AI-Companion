import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../config/index.js";

import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { ensureAdultUser } from "../services/message-quota.js";
import { SubscriptionModel, type SubscriptionDocument } from "../models/subscription.model.js";
import {
  isAllowedPlayProduct,
  verifyPlaySubscription
} from "../services/google-play.js";
import { getQuotaOverview } from "../services/message-quota.js";
import {
  createRazorpaySubscription,
  dateFromUnixSeconds,
  fetchRazorpaySubscription,
  getPremiumPlan,
  validateRazorpayPlan,
  isPremiumStatus,
  isReusableCheckoutStatus
} from "../services/razorpay-subscriptions.js";
import { success } from "../utils/api-response.js";
import { subscriptionsServiceEnabled, subscriptionRequest, cacheEntitlement, type Entitlement } from "../services/subscriptions-client.js";

const checkoutSchema = z.object({
  externalTransactionToken: z.string().min(1).max(4096).optional(),
  billingCountryCode: z.string().regex(/^[A-Z]{2}$/).optional(),
  billingAdministrativeArea: z.string().trim().max(80).optional(),
  planId: z.string().trim().optional()
});

const googleVerifySchema = z.object({
  purchaseToken: z.string().trim().min(8).max(4096),
  productId: z.string().trim().min(1).max(200)
});

const razorpayVerifySchema = z.object({
  razorpayPaymentId: z.string().trim().regex(/^pay_[a-zA-Z0-9]+$/),
  razorpaySubscriptionId: z.string().trim().regex(/^sub_[a-zA-Z0-9]+$/),
  razorpaySignature: z.string().trim().regex(/^[a-f0-9]{64}$/i)
});

export async function registerSubscriptionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/billing-options", async request => {
    await requireAuth(request);
    if (!subscriptionsServiceEnabled()) return success({ alternativeBillingEnabled: false, alternativeBillingCountries: [] });
    return success(await subscriptionRequest("/billing/options"));
  });
  app.get("/plan", async () => success(getPremiumPlan()));

  app.post("/razorpay/verify", async request => {
    const authed = await requireAuth(request);
    const body = razorpayVerifySchema.parse(request.body);
    if (!subscriptionsServiceEnabled()) throw AppError.serviceUnavailable("Payment verification requires the subscription service");
    const entitlement = await subscriptionRequest<Entitlement>("/subscriptions/confirm/razorpay", {
      ...body, userId: authed.auth.userId
    });
    return success({ subscription: serializeState(await cacheEntitlement(authed.auth.userId, entitlement)), usage: await getQuotaOverview(authed.auth.userId) });
  });

  app.post("/cancel", async request => {
    const authed = await requireAuth(request);
    if (!subscriptionsServiceEnabled()) throw AppError.serviceUnavailable("Subscription management requires the subscription service");
    const entitlement = await subscriptionRequest<Entitlement>("/subscriptions/cancel", { userId: authed.auth.userId });
    return success({ subscription: serializeState(await cacheEntitlement(authed.auth.userId, entitlement)), usage: await getQuotaOverview(authed.auth.userId) });
  });

  app.get("/me", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const subscription = await latestSyncedSubscription(authed.auth.userId);
    const usage = await getQuotaOverview(authed.auth.userId);
    return success({
      ...serializeState(subscription),
      usage
    });
  });

  app.post("/sync", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const subscription = await latestSyncedSubscription(authed.auth.userId, true);
    const usage = await getQuotaOverview(authed.auth.userId);
    return success({
      ...serializeState(subscription),
      usage
    });
  });

  app.post("/checkout", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    await ensureAdultUser(authed.auth.userId);
    const body = checkoutSchema.parse(request.body ?? {});
    if (subscriptionsServiceEnabled()) {
      const checkout = await subscriptionRequest<{ checkoutUrl: string; keyId: string; subscription: Entitlement }>("/subscriptions/checkout/razorpay", {
        userId: authed.auth.userId, email: authed.auth.user.email, name: authed.auth.user.name,
        externalTransactionToken: body.externalTransactionToken,
        billingCountryCode: body.billingCountryCode,
        billingAdministrativeArea: body.billingAdministrativeArea
      });
      const cached = await cacheEntitlement(authed.auth.userId, checkout.subscription);
      return success({ subscription: serializeState(cached), checkout: {
        provider: "razorpay", subscriptionId: checkout.subscription.providerSubscriptionId, checkoutUrl: checkout.checkoutUrl, keyId: checkout.keyId
      } });
    }
    if (body.externalTransactionToken) throw AppError.serviceUnavailable("Alternative billing requires the subscription service");
    const plan = getPremiumPlan();
    if (body.planId && body.planId !== plan.planId) {
      throw AppError.badRequest("Selected subscription plan is not available");
    }

    const latest = await latestSyncedSubscription(authed.auth.userId, true);
    if (latest?.active) {
      return success({
        subscription: serializeState(latest),
        checkout: null
      });
    }
    await validateRazorpayPlan();
    if (
      latest &&
      isReusableCheckoutStatus(latest.status) &&
      latest.checkoutUrl &&
      latest.planId === plan.planId
    ) {
      return success({
        subscription: serializeState(latest),
        checkout: {
          provider: "razorpay",
          subscriptionId: latest.providerSubscriptionId ?? "",
          checkoutUrl: latest.checkoutUrl
        }
      });
    }

    const created = await createRazorpaySubscription(authed.auth.userId, authed.auth.user);
    const subscription = await SubscriptionModel.create({
      userId: authed.auth.userId,
      provider: "razorpay",
      providerSubscriptionId: created.id,
      planId: created.plan_id || plan.planId,
      planName: plan.name,
      amount: plan.amount,
      currency: plan.currency,
      status: normalizeStatus(created.status),
      active: isPremiumStatus(normalizeStatus(created.status)),
      checkoutUrl: created.short_url ?? "",
      currentStart: dateFromUnixSeconds(created.current_start),
      currentEnd: dateFromUnixSeconds(created.current_end),
      endedAt: dateFromUnixSeconds(created.ended_at),
      lastSyncedAt: new Date(),
      providerPayload: created
    });

    return success({
      subscription: serializeState(subscription.toObject() as SubscriptionDocument),
      checkout: {
        provider: "razorpay",
        subscriptionId: created.id,
        checkoutUrl: created.short_url ?? ""
      }
    });
  });

  app.post("/google/verify", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = googleVerifySchema.parse(request.body);
    if (env.NODE_ENV === "production" && !subscriptionsServiceEnabled()) {
      throw AppError.serviceUnavailable("Google Play verification requires the subscription service");
    }
    if (subscriptionsServiceEnabled()) {
      const entitlement = await subscriptionRequest<Entitlement>("/subscriptions/confirm/google-play", {
        ...body, userId: authed.auth.userId, email: authed.auth.user.email, name: authed.auth.user.name
      });
      const cached = await cacheEntitlement(authed.auth.userId, entitlement);
      return success({ subscription: serializeState(cached), usage: await getQuotaOverview(authed.auth.userId) });
    }
    if (!isAllowedPlayProduct(body.productId)) {
      throw AppError.badRequest("Unknown Google Play product");
    }

    const verification = await verifyPlaySubscription(body.purchaseToken, body.productId);
    const plan = getPremiumPlan();

    const subscription = await SubscriptionModel.findOneAndUpdate(
      { providerSubscriptionId: body.purchaseToken },
      {
        $set: {
          userId: authed.auth.userId,
          provider: "google_play",
          planId: verification.productId,
          planName: plan.name,
          amount: plan.amount,
          currency: plan.currency,
          status: mapPlayStatus(verification.state),
          active: verification.active,
          currentStart: null,
          currentEnd: verification.expiryTime,
          endedAt: null,
          lastSyncedAt: new Date(),
          providerPayload: verification.raw
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    const usage = await getQuotaOverview(authed.auth.userId);
    return success({
      subscription: serializeState(subscription.toObject() as SubscriptionDocument),
      usage
    });
  });
}

function mapPlayStatus(state: string): SubscriptionDocument["status"] {
  if (state === "SUBSCRIPTION_STATE_ACTIVE" || state === "SUBSCRIPTION_STATE_IN_GRACE_PERIOD") {
    return "active";
  }
  if (
    state === "SUBSCRIPTION_STATE_PENDING" ||
    state === "SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED"
  ) {
    return "pending";
  }
  if (
    state === "SUBSCRIPTION_STATE_ON_HOLD" ||
    state === "SUBSCRIPTION_STATE_PAUSED"
  ) {
    return "halted";
  }
  if (
    state === "SUBSCRIPTION_STATE_CANCELED" ||
    state === "SUBSCRIPTION_STATE_DID_NOT_RENEW"
  ) {
    return "cancelled";
  }
  if (state === "SUBSCRIPTION_STATE_EXPIRED") {
    return "expired";
  }
  return "unknown";
}

async function latestSyncedSubscription(
  userId: string,
  forceSync = false
): Promise<SubscriptionDocument | null> {
  if (subscriptionsServiceEnabled()) {
    const entitlement = forceSync
      ? await subscriptionRequest<Entitlement>("/subscriptions/sync", { userId })
      : await subscriptionRequest<Entitlement>(`/subscriptions/${encodeURIComponent(userId)}`);
    return cacheEntitlement(userId, entitlement);
  }
  const latest = await SubscriptionModel.findOne({ userId }).sort({ updatedAt: -1 });
  if (!latest) {
    return null;
  }
  const subscription = latest.toObject() as SubscriptionDocument;
  if (!subscription.providerSubscriptionId) {
    return subscription;
  }
  if (!forceSync && recentlySynced(subscription.lastSyncedAt)) {
    return subscription;
  }

  return syncSubscription(subscription);
}

async function syncSubscription(subscription: SubscriptionDocument): Promise<SubscriptionDocument> {
  if (!subscription.providerSubscriptionId) {
    return subscription;
  }

  if (subscription.provider === "google_play") {
    const verification = await verifyPlaySubscription(
      subscription.providerSubscriptionId,
      subscription.planId
    );
    const updated = await SubscriptionModel.findByIdAndUpdate(
      subscription._id.toString(),
      {
        $set: {
          status: mapPlayStatus(verification.state),
          active: verification.active,
          currentEnd: verification.expiryTime,
          lastSyncedAt: new Date(),
          providerPayload: verification.raw
        }
      },
      { new: true }
    );
    return (updated?.toObject() as SubscriptionDocument | undefined) ?? subscription;
  }

  const remote = await fetchRazorpaySubscription(subscription.providerSubscriptionId);
  const status = normalizeStatus(remote.status);
  const updated = await SubscriptionModel.findByIdAndUpdate(
    subscription._id.toString(),
    {
      $set: {
        planId: remote.plan_id || subscription.planId,
        status,
        active: isPremiumStatus(status),
        checkoutUrl: remote.short_url ?? subscription.checkoutUrl ?? "",
        currentStart: dateFromUnixSeconds(remote.current_start),
        currentEnd: dateFromUnixSeconds(remote.current_end),
        endedAt: dateFromUnixSeconds(remote.ended_at),
        lastSyncedAt: new Date(),
        providerPayload: remote
      }
    },
    { new: true }
  );

  return (updated?.toObject() as SubscriptionDocument | undefined) ?? subscription;
}

function serializeState(subscription: SubscriptionDocument | null) {
  const plan = getPremiumPlan();
  if (!subscription) {
    return {
      active: false,
      status: "none",
      provider: "razorpay",
      plan
    };
  }

  return {
    active: subscription.active,
    status: subscription.status,
    provider: subscription.provider,
    autoRenew: subscription.autoRenew ?? false,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd ?? false,
    providerSubscriptionId: subscription.providerSubscriptionId ?? "",
    checkoutUrl: subscription.checkoutUrl ?? "",
    plan: {
      ...plan,
      planId: subscription.planId || plan.planId,
      name: subscription.planName || plan.name,
      amount: subscription.amount || plan.amount,
      currency: subscription.currency || plan.currency
    },
    currentStart: subscription.currentStart?.toISOString() ?? null,
    currentEnd: subscription.currentEnd?.toISOString() ?? null,
    endedAt: subscription.endedAt?.toISOString() ?? null,
    lastSyncedAt: subscription.lastSyncedAt?.toISOString() ?? null
  };
}

function normalizeStatus(status: unknown): SubscriptionDocument["status"] {
  if (typeof status !== "string") {
    return "unknown";
  }
  const normalized = status.toLowerCase();
  if (
    normalized === "created" ||
    normalized === "authenticated" ||
    normalized === "active" ||
    normalized === "pending" ||
    normalized === "halted" ||
    normalized === "cancelled" ||
    normalized === "completed" ||
    normalized === "expired"
  ) {
    return normalized;
  }
  return "unknown";
}

function recentlySynced(value: Date | null | undefined): boolean {
  if (!value) {
    return false;
  }
  return Date.now() - value.getTime() < 60_000;
}
