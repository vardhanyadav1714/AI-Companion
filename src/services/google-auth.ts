import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyRequest } from "fastify";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";

export type GoogleProfile = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string;
};

type GoogleTokenResponse = {
  id_token?: string;
  access_token?: string;
  error?: string;
  error_description?: string;
};

type GoogleTokenInfo = {
  aud?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  picture?: string;
};

type GoogleOAuthState = {
  redirectUri: string;
  exp: number;
};

export function buildGoogleOAuthUrl(request: FastifyRequest, redirectUri: string): string {
  ensureGoogleOAuthConfigured();
  const callbackUrl = googleCallbackUrl(request);
  const state = signState({
    redirectUri,
    exp: Date.now() + 10 * 60 * 1000
  });
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  url.searchParams.set("redirect_uri", callbackUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "select_account");
  return url.toString();
}

export async function exchangeGoogleOAuthCode(
  request: FastifyRequest,
  code: string
): Promise<GoogleProfile> {
  ensureGoogleOAuthConfigured();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: googleCallbackUrl(request)
    }),
    signal: AbortSignal.timeout(10_000)
  });
  const payload = (await response.json()) as GoogleTokenResponse;
  if (!response.ok || !payload.id_token) {
    throw AppError.badRequest(payload.error_description ?? payload.error ?? "Google sign-in failed");
  }
  return verifyGoogleIdToken(payload.id_token);
}

export async function verifyGoogleIdToken(idToken: string): Promise<GoogleProfile> {
  ensureGoogleClientConfigured();
  const url = new URL("https://oauth2.googleapis.com/tokeninfo");
  url.searchParams.set("id_token", idToken);
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw AppError.badRequest("Google ID token could not be verified");
  }
  const payload = (await response.json()) as GoogleTokenInfo;
  if (payload.aud !== env.GOOGLE_CLIENT_ID || !payload.sub || !payload.email) {
    throw AppError.badRequest("Google ID token audience is invalid");
  }
  const emailVerified = payload.email_verified === true || payload.email_verified === "true";
  if (!emailVerified) {
    throw AppError.badRequest("Google email is not verified");
  }
  return {
    sub: payload.sub,
    email: payload.email,
    emailVerified,
    name: payload.name ?? payload.email.split("@")[0] ?? "Eva User",
    picture: payload.picture ?? ""
  };
}

export function verifyOAuthState(state: string): GoogleOAuthState {
  const [encodedPayload, signature] = state.split(".");
  if (!encodedPayload || !signature) {
    throw AppError.badRequest("Invalid Google OAuth state");
  }
  const expected = sign(encodedPayload);
  if (!constantTimeEqual(signature, expected)) {
    throw AppError.badRequest("Invalid Google OAuth state");
  }
  const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as GoogleOAuthState;
  if (payload.exp <= Date.now()) {
    throw AppError.badRequest("Google OAuth state expired");
  }
  return payload;
}

function googleCallbackUrl(request: FastifyRequest): string {
  if (env.PUBLIC_API_BASE_URL) {
    return `${env.PUBLIC_API_BASE_URL.replace(/\/$/, "")}/auth/google/callback`;
  }
  const forwardedProto = request.headers["x-forwarded-proto"];
  const proto = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  const protocol = proto ?? request.protocol;
  return `${protocol}://${request.headers.host}/api/v1/auth/google/callback`;
}

function signState(payload: GoogleOAuthState): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encodedPayload}.${sign(encodedPayload)}`;
}

function sign(value: string): string {
  return createHmac("sha256", env.JWT_SECRET)
    .update(value)
    .digest("base64url");
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function ensureGoogleClientConfigured(): void {
  if (!env.GOOGLE_CLIENT_ID) {
    throw AppError.serviceUnavailable("Google sign-in is not configured");
  }
}

function ensureGoogleOAuthConfigured(): void {
  ensureGoogleClientConfigured();
  if (!env.GOOGLE_CLIENT_SECRET) {
    throw AppError.serviceUnavailable("Google OAuth is not configured");
  }
}
