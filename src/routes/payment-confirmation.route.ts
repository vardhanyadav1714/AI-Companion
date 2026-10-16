import { timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { PaymentConfirmationModel } from "../models/payment-confirmation.model.js";
import { UserModel } from "../models/user.model.js";
import { sendPaymentSuccessEmail } from "../services/email.js";
import { sendPushToUser } from "../services/notifications.js";
import { success } from "../utils/api-response.js";
import { cacheEntitlement, subscriptionRequest, subscriptionsServiceEnabled, type Entitlement } from "../services/subscriptions-client.js";

const confirmationSchema = z.object({
  type: z.literal("payment_confirmation"),
  data: z.object({
    eventId: z.string().trim().min(1).max(240),
    userId: z.string().regex(/^[a-f\d]{24}$/i),
    provider: z.enum(["google_play", "razorpay"]),
    eventType: z.string().trim().min(1).max(120),
    planId: z.string().trim().min(1).max(160),
    active: z.boolean(),
    status: z.string().trim().min(1).max(80),
    amount: z.number().nonnegative(),
    currency: z.string().trim().length(3),
    providerSubscriptionId: z.string().max(300),
    currentEnd: z.string().nullable(),
    notification: z
      .object({
        title: z.string().trim().min(1).max(200),
        body: z.string().trim().min(1).max(300)
      })
      .optional()
  })
});

export async function registerPaymentConfirmationRoutes(app: FastifyInstance): Promise<void> {
  app.post("/internal/payment-confirmation", async (request: FastifyRequest) => {
    requireConfirmationToken(request);
    const body = confirmationSchema.parse(request.body ?? {});
    const { data } = body;
    if (subscriptionsServiceEnabled()) {
      // Re-read the authoritative entitlement: delayed queue callbacks must
      // never restore access after a later cancellation or revocation.
      const current = await subscriptionRequest<Entitlement>(`/subscriptions/${encodeURIComponent(data.userId)}`);
      await cacheEntitlement(data.userId, current);
      const paymentNotice = Boolean(data.notification && /failed|refund/.test(data.eventType));
      if (!paymentNotice && (current.active !== data.active || current.status !== data.status || current.currentEnd !== data.currentEnd || current.providerSubscriptionId !== data.providerSubscriptionId)) {
        return success({ status: "skipped", reason: "superseded_entitlement" });
      }
    }
    // Inactive events are skipped unless they carry an explicit user
    // notification (e.g. a failed-payment nudge).
    if (!data.active && !data.notification) {
      return success({ status: "skipped", reason: "inactive_entitlement" });
    }

    const existing = await PaymentConfirmationModel.findOne({ eventId: data.eventId }).lean();
    if (existing?.status === "completed") {
      return success({ status: "already_delivered", eventId: data.eventId });
    }

    try {
      await PaymentConfirmationModel.updateOne({ eventId: data.eventId }, { $setOnInsert: {
        userId: data.userId, provider: data.provider, status: "failed", payload: data
      } }, { upsert: true });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    const claim = await PaymentConfirmationModel.findOneAndUpdate(
      { eventId: data.eventId, $or: [{ status: "failed" }, { updatedAt: { $lt: new Date(Date.now() - 60000) }, status: "processing" }] },
      {
        $set: {
          userId: data.userId,
          provider: data.provider,
          status: "processing",
          payload: data,
          lastError: ""
        }
      },
      { new: true }
    );
    if (!claim) {
      const current = await PaymentConfirmationModel.findOne({ eventId: data.eventId }).lean();
      if (current?.status === "completed") return success({ status: "already_delivered", eventId: data.eventId });
      throw AppError.serviceUnavailable("Payment confirmation is already being delivered");
    }

    try {
      const providerLabel = data.provider === "google_play" ? "Google Play" : "Razorpay";
      const notification =
        data.notification ??
        (data.status === "grace_period" || data.status === "halted"
          ? {
              title: "Action needed for Eva Premium",
              body: "Your renewal payment had an issue, but Premium continues for now. Please update your payment method soon."
            }
          : {
              title: "Eva Premium is active",
              body: `Your ${providerLabel} payment was confirmed. Premium chat is ready.`
            });
      const delivery = await sendPushToUser(
        data.userId,
        notification,
        {
          event: "payment_confirmation",
          eventId: data.eventId,
          provider: data.provider,
          planId: data.planId,
          subscriptionStatus: data.status
        }
      );

      if (delivery.sent === 0 && delivery.failed > delivery.prunedTokens) {
        throw new Error("Push delivery failed; retry required");
      }

      // Email receipt is best-effort: the push is the guaranteed channel, and
      // a failed email is recorded instead of retrying the whole confirmation
      // (which would duplicate the push).
      let emailStatus = "skipped";
      const user = await UserModel.findById(data.userId)
        .lean<{ email?: string; name?: string } | null>();
      if (user?.email && data.provider === "razorpay" && data.active && ["active", "completed"].includes(data.status) && data.amount > 0 && !data.notification && /captured|charged/.test(data.eventType)) {
        try {
          await sendPaymentSuccessEmail(user.email, {
            name: user.name || "there",
            planId: data.planId,
            provider: data.provider,
            amount: data.amount,
            currency: data.currency,
            currentEnd: data.currentEnd
          });
          emailStatus = "sent";
        } catch (emailError) {
          request.log.warn({ err: emailError }, "Payment confirmation email failed");
          emailStatus = "failed";
        }
      }

      await PaymentConfirmationModel.updateOne(
        { eventId: data.eventId, updatedAt: claim.updatedAt },
        { $set: { status: "completed", delivery, emailStatus } }
      );
      return success({ status: "delivered", eventId: data.eventId, delivery, emailStatus });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Payment confirmation delivery failed";
      await PaymentConfirmationModel.updateOne(
        { eventId: data.eventId, updatedAt: claim.updatedAt },
        { $set: { status: "failed", lastError: message } }
      );
      throw AppError.serviceUnavailable("Payment confirmation delivery failed");
    }
  });

  app.get("/internal/payments/report", async (request: FastifyRequest) => {
    requireConfirmationToken(request);
    const query = z
      .object({ days: z.coerce.number().int().min(1).max(365).default(30) })
      .parse(request.query ?? {});
    const since = new Date(Date.now() - query.days * 24 * 60 * 60 * 1000);
    const receiptFilter = { status: "completed", createdAt: { $gte: since }, "payload.active": true,
      "payload.provider": "razorpay", "payload.status": { $in: ["active", "completed"] }, "payload.amount": { $gt: 0 },
      "payload.eventType": { $regex: "captured|charged" }, "payload.notification": { $exists: false } };

    const totalsAggregate = await PaymentConfirmationModel.aggregate([
      { $match: receiptFilter },
      {
        $group: {
          _id: null,
          confirmed: { $sum: 1 },
          revenue: { $sum: "$payload.amount" }
        }
      }
    ]);
    const byProviderPlan = await PaymentConfirmationModel.aggregate([
      { $match: receiptFilter },
      {
        $group: {
          _id: { provider: "$payload.provider", planId: "$payload.planId", currency: "$payload.currency" },
          confirmed: { $sum: 1 },
          revenue: { $sum: "$payload.amount" }
        }
      },
      { $sort: { revenue: -1 } }
    ]);
    const byEventType = await PaymentConfirmationModel.aggregate([
      { $match: receiptFilter },
      {
        $group: {
          _id: { eventType: "$payload.eventType", provider: "$payload.provider" },
          confirmed: { $sum: 1 },
          revenue: { $sum: "$payload.amount" }
        }
      },
      { $sort: { confirmed: -1 } }
    ]);
    const renewals = byEventType
      .filter(group => /charge|renew/i.test(group._id.eventType))
      .reduce((sum, group) => sum + group.confirmed, 0);
    const recent = await PaymentConfirmationModel.find({ status: "completed" })
      .sort({ updatedAt: -1 })
      .limit(50)
      .select("eventId userId provider emailStatus payload updatedAt")
      .lean();

    return success({
      windowDays: query.days,
      revenueScope: "captured_razorpay_confirmations",
      totals: {
        confirmed: totalsAggregate[0]?.confirmed ?? 0,
        revenue: totalsAggregate[0]?.revenue ?? 0,
        renewals
      },
      byEventType,
      byProviderPlan,
      recent
    });
  });
}

function requireConfirmationToken(request: FastifyRequest): void {
  const configured = env.PAYMENT_CONFIRMATION_TOKEN.trim();
  const supplied = String(request.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!configured || !supplied) throw new AppError("Payment confirmation authentication failed", "FORBIDDEN", 403);
  const expected = Buffer.from(configured);
  const actual = Buffer.from(supplied);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new AppError("Payment confirmation authentication failed", "FORBIDDEN", 403);
  }
}
