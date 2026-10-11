import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AppError } from "../errors/app-error.js";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), enabled: vi.fn(), request: vi.fn(), cache: vi.fn() }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: mocks.auth }));
vi.mock("../services/subscriptions-client.js", () => ({
  subscriptionsServiceEnabled: mocks.enabled, subscriptionRequest: mocks.request, cacheEntitlement: mocks.cache
}));
vi.mock("../services/message-quota.js", () => ({ ensureAdultUser: vi.fn().mockResolvedValue(undefined), getQuotaOverview: async () => ({ premium: true, freeRemaining: null }) }));
vi.mock("../services/razorpay-subscriptions.js", () => ({ getPremiumPlan: () => ({ amount: 49900, currency: "INR", interval: "monthly" }) }));
vi.mock("../services/google-play.js", () => ({ isAllowedPlayProduct: () => true, verifyPlaySubscription: vi.fn() }));

beforeAll(() => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost/test";
  process.env.MONGODB_DATABASE = "test";
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ auth: { userId: "owner", user: { email: "test@example.com", name: "Tester" } } });
  mocks.enabled.mockReturnValue(true);
  mocks.cache.mockResolvedValue({ active: true, status: "active", provider: "razorpay" });
  mocks.request.mockResolvedValue({ active: true });
});
const payment = { razorpayPaymentId: "pay_test", razorpaySubscriptionId: "sub_test", razorpaySignature: "a".repeat(64) };
async function send(payload: unknown = payment, path = "/razorpay/verify", method: "GET" | "POST" = "POST") {
  const app = Fastify();
  const { registerErrorHandler } = await import("../middleware/error-handler.js");
  const { registerSubscriptionRoutes } = await import("./subscriptions.route.js");
  registerErrorHandler(app);
  await registerSubscriptionRoutes(app);
  try { return await app.inject({ method, url: path, ...(method === "POST" ? { payload } : {}) }); }
  finally { await app.close(); }
}
it("verifies using the authenticated owner, not a supplied user id", async () => {
  const response = await send({ ...payment, userId: "attacker" });
  expect(response.statusCode).toBe(200);
  expect(mocks.request).toHaveBeenCalledWith("/subscriptions/confirm/razorpay", { ...payment, userId: "owner" });
  expect(response.json().data.subscription.active).toBe(true);
});
it("rejects malformed callback signatures before contacting billing", async () => {
  expect((await send({ ...payment, razorpaySignature: "fake" })).statusCode).toBe(400);
  expect(mocks.request).not.toHaveBeenCalled();
});
it("requires authentication", async () => {
  mocks.auth.mockRejectedValue(new AppError("Sign in", "AUTHENTICATION_REQUIRED", 401));
  expect((await send()).statusCode).toBe(401);
  expect(mocks.request).not.toHaveBeenCalled();
});
it("fails closed when the billing service is disabled", async () => {
  mocks.enabled.mockReturnValue(false);
  expect((await send()).statusCode).toBe(503);
  expect(mocks.cache).not.toHaveBeenCalled();
});
it("does not activate membership when billing verification fails", async () => {
  mocks.request.mockRejectedValue(AppError.badRequest("Payment not captured"));
  expect((await send()).statusCode).toBe(400);
  expect(mocks.cache).not.toHaveBeenCalled();
});
it("passes the public key and server subscription id to native checkout", async () => {
  mocks.request.mockResolvedValue({ keyId: "rzp_test_public", checkoutUrl: "https://rzp.io/test", subscription: { providerSubscriptionId: "sub_test" } });
  const response = await send({ externalTransactionToken: "play-choice-token" }, "/checkout");
  expect(response.statusCode).toBe(200);
  expect(response.json().data.checkout).toEqual({ provider: "razorpay", keyId: "rzp_test_public", subscriptionId: "sub_test", checkoutUrl: "https://rzp.io/test" });
});
it("forwards India choice metadata with the authenticated owner", async () => {
  mocks.request.mockResolvedValue({ keyId: "rzp_test_public", subscription: { providerSubscriptionId: "sub_test" } });
  const choice = { externalTransactionToken: "play-choice-token", billingCountryCode: "IN", billingAdministrativeArea: "DELHI" };
  expect((await send({ ...choice, userId: "attacker" }, "/checkout")).statusCode).toBe(200);
  expect(mocks.request).toHaveBeenCalledWith("/subscriptions/checkout/razorpay", {
    ...choice, userId: "owner", email: "test@example.com", name: "Tester"
  });
});
it("uses the billing service rollout switch instead of hard-coding enabled", async () => {
  mocks.request.mockResolvedValue({ alternativeBillingEnabled: false, alternativeBillingCountries: ["IN"] });
  const response = await send(undefined, "/billing-options", "GET");
  expect(response.json().data.alternativeBillingEnabled).toBe(false);
  expect(mocks.request).toHaveBeenCalledWith("/billing/options");
});
it("falls back to Play-only options when the subscription service is disabled", async () => {
  mocks.enabled.mockReturnValue(false);
  const response = await send(undefined, "/billing-options", "GET");
  expect(response.json().data).toEqual({ alternativeBillingEnabled: false, alternativeBillingCountries: [] });
  expect(mocks.request).not.toHaveBeenCalled();
});
