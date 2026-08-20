import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { SubscriptionModel, type SubscriptionDocument } from "../models/subscription.model.js";
import {
  createRazorpaySubscription,
  dateFromUnixSeconds,
  fetchRazorpaySubscription,
  getPremiumPlan,
  isPremiumStatus,
  isReusableCheckoutStatus,
  type RazorpaySubscription
} from "../services/razorpay-subscriptions.js";
import { success } from "../utils/api-response.js";

const checkoutSchema = z.object({
  planId: z.string().trim().optional()
});

export async function registerSubscriptionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/plan", async () => success(getPremiumPlan()));

  app.get("/me", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const subscription = await latestSyncedSubscription(authed.auth.userId);
    return success(serializeState(subscription));
  });

  app.post("/sync", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const subscription = await latestSyncedSubscription(authed.auth.userId, true);
    return success(serializeState(subscription));
  });

  app.post("/checkout", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = checkoutSchema.parse(request.body ?? {});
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
}

async function latestSyncedSubscription(
  userId: string,
  forceSync = false
): Promise<SubscriptionDocument | null> {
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
