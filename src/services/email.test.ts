import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyBaseLogger } from "fastify";

const config = vi.hoisted(() => ({
  NODE_ENV: "production", EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "resend-test-key", RESEND_FROM_EMAIL: "Eva <old@example.invalid>",
  BREVO_API_KEY: "brevo-test-key", BREVO_FROM_EMAIL: "eva@example.invalid", BREVO_FROM_NAME: "Eva"
}));
vi.mock("../config/index.js", () => ({ env: config }));
vi.mock("./auth-codes.js", () => ({ reserveSecurityBudget: vi.fn().mockResolvedValue(undefined) }));
import { sendEmailCode, sendPaymentSuccessEmail } from "./email.js";

const fetchMock = vi.fn();
const logger = { error: vi.fn(), warn: vi.fn() };
const log = logger as unknown as FastifyBaseLogger;
const details = { name: "<Customer>", planId: "monthly", provider: "razorpay", amount: 49900, currency: "INR", currentEnd: null };
function payload(): Record<string, unknown> {
  return JSON.parse(fetchMock.mock.calls[0]![1].body as string) as Record<string, unknown>;
}
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(config, { NODE_ENV: "production", EMAIL_PROVIDER: "brevo", BREVO_API_KEY: "brevo-test-key", BREVO_FROM_EMAIL: "eva@example.invalid" });
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(new Response("{}", { status: 201 }));
});
afterEach(() => vi.unstubAllGlobals());

describe("transactional email providers", () => {
  it("sends login codes through Brevo with its API contract", async () => {
    await sendEmailCode("user@example.invalid", "123456", log);
    expect(fetchMock).toHaveBeenCalledWith("https://api.brevo.com/v3/smtp/email", expect.objectContaining({
      headers: expect.objectContaining({ "api-key": "brevo-test-key" }), signal: expect.any(AbortSignal)
    }));
    expect(payload()).toMatchObject({ sender: { name: "Eva", email: "eva@example.invalid" }, to: [{ email: "user@example.invalid" }], textContent: expect.stringContaining("123456") });
  });
  it("preserves deletion email subject and escapes HTML", async () => {
    await sendEmailCode("user@example.invalid", "<123>", log, { subject: "Delete account", intro: "Confirm <deletion>" });
    expect(payload()).toMatchObject({ subject: "Delete account", htmlContent: expect.stringContaining("&lt;123&gt;") });
    expect(payload().htmlContent).toContain("&lt;deletion&gt;");
  });
  it("sends payment confirmations through Brevo without an OTP", async () => {
    await sendPaymentSuccessEmail("user@example.invalid", details);
    expect(payload().htmlContent).toContain("INR 499.00");
    expect(payload().htmlContent).toContain("&lt;Customer&gt;");
    expect(payload().htmlContent).toContain("daily fair-use allowances");
    expect(payload().htmlContent).not.toContain("Unlimited chats");
    expect(payload()).not.toHaveProperty("textContent");
  });
  it("retains Resend compatibility for rollback", async () => {
    config.EMAIL_PROVIDER = "resend";
    await sendEmailCode("user@example.invalid", "123456", log);
    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer resend-test-key" }) }));
    expect(payload()).toMatchObject({ from: config.RESEND_FROM_EMAIL, to: "user@example.invalid", text: expect.stringContaining("123456") });
    expect(payload()).not.toHaveProperty("sender");
  });
  it.each(["BREVO_API_KEY", "BREVO_FROM_EMAIL"] as const)("fails closed in production without %s", async key => {
    config[key] = "";
    await expect(sendEmailCode("user@example.invalid", "123456", log)).rejects.toThrow("not configured");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("does not disclose provider bodies or fall back when sends fail", async () => {
    fetchMock.mockResolvedValue(new Response("private-code-and-recipient", { status: 429 }));
    await expect(sendEmailCode("user@example.invalid", "123456", log)).rejects.toThrow("HTTP 429");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith({ provider: "brevo", statusCode: 429 }, "Email send failed");
  });
  it("does not retry ambiguous network failures", async () => {
    fetchMock.mockRejectedValue(new DOMException("Timed out", "TimeoutError"));
    await expect(sendEmailCode("user@example.invalid", "123456", log)).rejects.toThrow("Timed out");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
