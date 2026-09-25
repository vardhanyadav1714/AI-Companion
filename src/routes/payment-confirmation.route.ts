import { timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { PaymentConfirmationModel } from "../models/payment-confirmation.model.js";
import { sendPushToUser } from "../services/notifications.js";
import { success } from "../utils/api-response.js";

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
    currentEnd: z.string().nullable()
  })
});

export async function registerPaymentConfirmationRoutes(app: FastifyInstance): Promise<void> {
  app.post("/internal/payment-confirmation", async (request: FastifyRequest) => {
    requireConfirmationToken(request);
    const body = confirmationSchema.parse(request.body ?? {});
    const { data } = body;
    if (!data.active) return success({ status: "skipped", reason: "inactive_entitlement" });

    const existing = await PaymentConfirmationModel.findOne({ eventId: data.eventId }).lean();
    if (existing?.status === "completed") {
      return success({ status: "already_delivered", eventId: data.eventId });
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
      { upsert: true, new: true }
    );

    try {
      const delivery = await sendPushToUser(
        data.userId,
        {
          title: "Eva Premium is active",
          body: `Your ${data.provider === "google_play" ? "Google Play" : "Razorpay"} payment was confirmed. Premium chat is ready.`
        },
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
      await PaymentConfirmationModel.updateOne(
        { eventId: data.eventId, updatedAt: claim.updatedAt },
        { $set: { status: "completed", delivery } }
      );
      return success({ status: "delivered", eventId: data.eventId, delivery });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Payment confirmation delivery failed";
      await PaymentConfirmationModel.updateOne(
        { eventId: data.eventId, updatedAt: claim.updatedAt },
        { $set: { status: "failed", lastError: message } }
      );
      throw AppError.serviceUnavailable("Payment confirmation delivery failed");
    }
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
