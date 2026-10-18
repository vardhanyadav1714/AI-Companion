import { createHmac } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import type * as GoogleAuth from "./google-auth.js";
let auth: typeof GoogleAuth;
const secret = "oauth-security-test-secret-long-enough";
const request = { headers: { host: "localhost" }, protocol: "http" } as FastifyRequest;
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
beforeAll(async () => {
  Object.assign(process.env, { JWT_SECRET: secret, MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", GOOGLE_CLIENT_ID: "test-client", GOOGLE_WEB_CLIENT_ID: "test-web-client", GOOGLE_CLIENT_SECRET: "test-secret" });
  auth = await import("./google-auth.js");
});
afterEach(() => vi.unstubAllGlobals());
function start() { return new URL(auth.buildGoogleOAuthUrl(request, "ai-companion://auth/google", auth.mobileCodeChallenge(verifier))); }
function sign(payload: unknown) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return encoded + "." + createHmac("sha256", secret).update(encoded).digest("base64url");
}
it("uses S256 and fresh state/nonce for each browser flow", () => {
  expect(auth.mobileCodeChallenge(verifier)).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const one = start(), two = start();
  expect(one.searchParams.get("code_challenge_method")).toBe("S256");
  expect(one.searchParams.get("state")).not.toBe(two.searchParams.get("state"));
  const state = auth.verifyOAuthState(one.searchParams.get("state")!);
  expect(state.nonce).toBe(one.searchParams.get("nonce"));
  expect(state.codeChallenge).toBe(auth.mobileCodeChallenge(verifier));
});
it("requires a matching browser cookie and rejects missing or cross-browser state", () => {
  const state = start().searchParams.get("state")!;
  const cookie = `other=value; eva_oauth=${auth.oauthBrowserBinding(state)}`;
  expect(() => auth.verifyOAuthBrowserBinding(state, cookie)).not.toThrow();
  expect(() => auth.verifyOAuthBrowserBinding(state, undefined)).toThrow();
  expect(() => auth.verifyOAuthBrowserBinding(start().searchParams.get("state")!, cookie)).toThrow();
});
it("rejects extra segments, malformed signed payloads, expiry and unsafe redirects", () => {
  const valid = auth.verifyOAuthState(start().searchParams.get("state")!);
  for (const state of [sign({ ...valid, exp: 0 }), sign({ ...valid, exp: "later" }), sign({ ...valid, redirectUri: "https://attacker.invalid" }), sign({ ...valid, nonce: "" }), start().searchParams.get("state")! + ".extra", sign(null)]) {
    expect(() => auth.verifyOAuthState(state)).toThrow();
  }
});
it("accepts the explicitly configured web audience and rejects unrelated clients", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ aud: "test-web-client", sub: "web-sub", email: "web@example.invalid", email_verified: true })));
  vi.stubGlobal("fetch", fetchMock);
  await expect(auth.verifyGoogleIdToken("web-token")).resolves.toMatchObject({ sub: "web-sub" });
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ aud: "untrusted-client", sub: "web-sub", email: "web@example.invalid", email_verified: true })));
  await expect(auth.verifyGoogleIdToken("untrusted-token")).rejects.toThrow("audience");
});

it("sends the server verifier and verifies Google's returned nonce", async () => {
  const state = auth.verifyOAuthState(start().searchParams.get("state")!);
  const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ id_token: "verified-token" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ aud: "test-client", sub: "sub", email: "test@example.invalid", email_verified: true, nonce: state.nonce })));
  vi.stubGlobal("fetch", fetchMock);
  await expect(auth.exchangeGoogleOAuthCode(request, "code", state)).resolves.toMatchObject({ sub: "sub" });
  const body = fetchMock.mock.calls[0]![1].body as URLSearchParams;
  expect(body.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ aud: "test-client", sub: "sub", email: "test@example.invalid", email_verified: true, nonce: "different" })));
  await expect(auth.verifyGoogleIdToken("verified-token", state.nonce)).rejects.toThrow("nonce");
});
