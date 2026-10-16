import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type * as confirmationModule from "./payment-confirmation.route.js";
import type * as errorModule from "../middleware/error-handler.js";

const mocks = vi.hoisted(() => ({ existing: vi.fn(), claim: vi.fn(), update: vi.fn(), entitlement: vi.fn(), cache: vi.fn(), push: vi.fn(), email: vi.fn(), aggregate: vi.fn(), recent: vi.fn() }));
vi.mock("../models/payment-confirmation.model.js", () => ({ PaymentConfirmationModel: {
  findOne: () => ({ lean: mocks.existing }), findOneAndUpdate: mocks.claim, updateOne: mocks.update,
  aggregate: mocks.aggregate, find: () => ({ sort: () => ({ limit: () => ({ select: () => ({ lean: mocks.recent }) }) }) })
} }));
vi.mock("../models/user.model.js", () => ({ UserModel: { findById: () => ({ lean: async () => ({ email: "test@example.com", name: "Tester" }) }) } }));
vi.mock("../services/subscriptions-client.js", () => ({
  subscriptionsServiceEnabled: () => true, subscriptionRequest: mocks.entitlement, cacheEntitlement: mocks.cache
}));
vi.mock("../services/notifications.js", () => ({ sendPushToUser: mocks.push }));
vi.mock("../services/email.js", () => ({ sendPaymentSuccessEmail: mocks.email }));

let register: typeof confirmationModule.registerPaymentConfirmationRoutes;
let errors: typeof errorModule.registerErrorHandler;
const end = "2027-01-01T00:00:00.000Z";
const data = { eventId: "test-event", userId: "507f1f77bcf86cd799439011", provider: "razorpay", eventType: "subscription.charged", planId: "eva_premium_monthly",
  active: true, status: "active", amount: 49900, currency: "INR", providerSubscriptionId: "sub_test", currentEnd: end };

beforeAll(async () => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost/test";
  process.env.MONGODB_DATABASE = "test";
  process.env.PAYMENT_CONFIRMATION_TOKEN = "test-only-confirmation-token";
  ({ registerPaymentConfirmationRoutes: register } = await import("./payment-confirmation.route.js"));
  ({ registerErrorHandler: errors } = await import("../middleware/error-handler.js"));
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.existing.mockResolvedValue(null);
  mocks.claim.mockResolvedValue({ updatedAt: new Date() });
  mocks.entitlement.mockResolvedValue({ ...data });
  mocks.push.mockResolvedValue({ sent: 1, failed: 0, prunedTokens: 0 });
  mocks.aggregate.mockResolvedValue([]);
  mocks.recent.mockResolvedValue([]);
});
async function send(payload = data) {
  const app = Fastify();
  errors(app);
  await register(app);
  try {
    return await app.inject({ method: "POST", url: "/internal/payment-confirmation", headers: { authorization: "Bearer test-only-confirmation-token" },
      payload: { type: "payment_confirmation", data: payload } });
  } finally { await app.close(); }
}

it("refreshes the cached entitlement before skipping an inactive event", async () => {
  const inactive = { ...data, active: false, status: "expired" };
  mocks.entitlement.mockResolvedValue(inactive);
  expect((await send(inactive)).statusCode).toBe(200);
  expect(mocks.cache).toHaveBeenCalledWith(data.userId, inactive);
  expect(mocks.push).not.toHaveBeenCalled();
});

it("does not notify a stale expired state after the subscription has renewed", async () => {
  const payload = { ...data, active: false, status: "expired", notification: { title: "Expired", body: "Old notification" } };
  const response = await send(payload);
  expect(response.json().data.reason).toBe("superseded_entitlement");
  expect(mocks.push).not.toHaveBeenCalled();
});

it("does not send twice when another worker already owns the delivery", async () => {
  mocks.claim.mockResolvedValue(null);
  expect((await send()).statusCode).toBe(503);
  expect(mocks.push).not.toHaveBeenCalled();
});

it("returns success without repeating a completed receipt", async () => {
  mocks.existing.mockResolvedValue({ status: "completed" });
  expect((await send()).json().data.status).toBe("already_delivered");
  expect(mocks.push).not.toHaveBeenCalled();
});

it("sends a receipt email for a captured Razorpay payment", async () => {
  expect((await send()).statusCode).toBe(200);
  expect(mocks.email).toHaveBeenCalledTimes(1);
});

it("receipts a completed one-cycle purchase while its paid access remains valid", async () => {
  const payload = { ...data, status: "completed", amount: 100 };
  mocks.entitlement.mockResolvedValue(payload);
  expect((await send(payload)).statusCode).toBe(200);
  expect(mocks.email).toHaveBeenCalledWith("test@example.com", expect.objectContaining({ amount: 100 }));
});

it("does not send a success email for a zero-amount state notification", async () => {
  expect((await send({ ...data, amount: 0 })).statusCode).toBe(200);
  expect(mocks.email).not.toHaveBeenCalled();
});

it("counts captured positive Razorpay receipts, including completed single-cycle plans, not state callbacks", async () => {
  const app = Fastify();
  errors(app);
  await register(app);
  try {
    const r = await app.inject({ url: "/internal/payments/report?days=1", headers: { authorization: "Bearer test-only-confirmation-token" } });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.revenueScope).toBe("captured_razorpay_confirmations");
    for (const [pipeline] of mocks.aggregate.mock.calls) {
      expect(pipeline[0].$match).toMatchObject({ "payload.provider": "razorpay", "payload.amount": { $gt: 0 },
        "payload.status": { $in: ["active", "completed"] }, "payload.eventType": { $regex: "captured|charged" } });
    }
  } finally { await app.close(); }
});

it("does not send a payment-success email for a refund notice", async () => {
  expect((await send({ ...data, eventType: "refund.processed", notification: { title: "Refunded", body: "Payment refunded" } })).statusCode).toBe(200);
  expect(mocks.push).toHaveBeenCalledTimes(1);
  expect(mocks.email).not.toHaveBeenCalled();
});
