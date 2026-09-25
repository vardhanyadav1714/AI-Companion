import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../config/index.js", () => ({ env: {
  RAZORPAY_KEY_ID: "test", RAZORPAY_KEY_SECRET: "test", RAZORPAY_SUBSCRIPTION_PLAN_ID: "plan_test",
  RAZORPAY_SUBSCRIPTION_AMOUNT: 49900, RAZORPAY_SUBSCRIPTION_CURRENCY: "INR"
} }));
const { validateRazorpayPlan, isPremiumStatus } = await import("./razorpay-subscriptions.js");
afterEach(() => vi.unstubAllGlobals());
describe("legacy billing safety", () => {
  it("never grants access for mandate authentication alone", () => {
    expect(isPremiumStatus("authenticated")).toBe(false);
    expect(isPremiumStatus("active")).toBe(true);
  });
  it.each([49900, 29900])("checks the provider price %s", async amount => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "plan_test", period: "monthly", interval: 1, item: { amount, currency: "INR" } }))));
    if (amount === 49900) await expect(validateRazorpayPlan()).resolves.toBeUndefined();
    else await expect(validateRazorpayPlan()).rejects.toThrow("does not match");
  });
});
