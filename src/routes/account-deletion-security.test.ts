import Fastify from "fastify";
import type { registerAccountDeletionRoutes } from "./account-deletion.route.js";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ find: vi.fn(), create: vi.fn(), update: vi.fn(), send: vi.fn(), reserve: vi.fn() }));
vi.mock("../models/user.model.js", () => ({ UserModel: { findOne: mocks.find } }));
vi.mock("../models/email-code.model.js", () => ({ EmailCodeModel: { create: mocks.create, updateMany: mocks.update } }));
vi.mock("../services/email.js", () => ({ sendEmailCode: mocks.send }));
vi.mock("../services/auth-codes.js", () => ({ reserveEmailCode: mocks.reserve, consumeEmailCode: vi.fn() }));
vi.mock("../services/account-deletion.js", () => ({ deleteAccountData: vi.fn() }));
let register: typeof registerAccountDeletionRoutes;
beforeAll(async () => {
  Object.assign(process.env, { JWT_SECRET: "deletion-page-test-secret-long-enough", MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", PLAY_STORE_TEST_LOGIN_ENABLED: "true", PLAY_STORE_TEST_EMAIL: "review@example.invalid", PLAY_STORE_TEST_OTP: "123456" });
  ({ registerAccountDeletionRoutes: register } = await import("./account-deletion.route.js"));
});
afterEach(() => vi.clearAllMocks());
it("renders fresh CSP nonces with framing disabled and honest deletion disclosures", async () => {
  const app = Fastify(); await register(app);
  try {
    const one = await app.inject({ url: "/account/delete" });
    const two = await app.inject({ url: "/account/delete" });
    expect(one.statusCode).toBe(200);
    expect(one.headers["cross-origin-opener-policy"]).toBe("same-origin-allow-popups");
    expect(one.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    const csp = one.headers["content-security-policy"] as string;
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).toContain("frame-ancestors 'none'");
    const nonce = csp.match(/'nonce-([^']+)'/)![1];
    expect(one.body.split(`nonce="${nonce}"`)).toHaveLength(4);
    expect(two.headers["content-security-policy"]).not.toBe(csp);
    expect(one.body).toContain("existing backups are not immediately erased");
    expect(one.body).toContain("support@merigf.com");
  } finally { await app.close(); }
});
it("sends a fresh deletion OTP even for a configured review account", async () => {
  mocks.find.mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: "review-id", email: "review@example.invalid", name: "Review" }) });
  const app = Fastify(); await register(app);
  try {
    const response = await app.inject({ method: "POST", url: "/api/v1/account-deletion/email/start", payload: { email: "review@example.invalid" } });
    expect(response.statusCode).toBe(200);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0]![1]).toMatch(/^\d{6}$/);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ purpose: "account_deletion" }));
  } finally { await app.close(); }
});
