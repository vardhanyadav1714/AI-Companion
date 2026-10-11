import { createHmac, randomBytes, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { EmailCodeModel } from "../models/email-code.model.js";
import { MobileAuthCodeModel } from "../models/mobile-auth-code.model.js";
import { UserModel } from "../models/user.model.js";
import { sendEmailCode } from "../services/email.js";
import {
  buildGoogleOAuthUrl,
  exchangeGoogleOAuthCode,
  verifyGoogleIdToken,
  verifyOAuthState
} from "../services/google-auth.js";
import { createAuthSession, rotateAuthSession, revokeAuthSessions } from "../services/auth-sessions.js";
import { consumeEmailCode, reserveEmailCode } from "../services/auth-codes.js";
import {
  findOrCreateEmailUser,
  findOrCreateGoogleUser,
  serializeUser,
  type UserLike
} from "../services/users.js";
import { success } from "../utils/api-response.js";

const emailStartSchema = z.object({
  email: z.string().email(),
  name: z.string().trim().max(80).optional().default("")
});

const emailVerifySchema = z.object({
  email: z.string().email(),
  code: z.string().trim().min(4).max(12)
});

const googleTokenSchema = z.object({
  idToken: z.string().trim().min(20)
});

const googleExchangeSchema = z.object({
  code: z.string().trim().min(20)
});

const refreshSchema = z.object({
  refreshToken: z.string().trim().min(20)
});

const signInCodeFilter = (email: string) => ({
  email,
  consumedAt: { $exists: false },
  $or: [{ purpose: "sign_in" }, { purpose: { $exists: false } }]
});

export async function registerAuthRoutes(app: FastifyInstance): Promise<void> {
  app.post("/email/start", { config: { rateLimit: { max: 5, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => r.ip } } }, async (request) => {
    const body = emailStartSchema.parse(request.body);
    const email = body.email.trim().toLowerCase();

    await reserveEmailCode(email);

    const isPlayStoreTestLogin = isPlayStoreTestEmail(email);
    const code =
      isPlayStoreTestLogin && env.PLAY_STORE_TEST_OTP
        ? env.PLAY_STORE_TEST_OTP
        : randomInt(100_000, 1_000_000).toString();

    await EmailCodeModel.updateMany(signInCodeFilter(email), { $set: { consumedAt: new Date() } });
    await EmailCodeModel.create({
      email,
      name: body.name,
      purpose: "sign_in",
      codeHash: hashSecret(email, code),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000)
    });

    if (isPlayStoreTestLogin) {
      request.log.info({ email }, "Created Play Store review test OTP");
    } else {
      await sendEmailCode(email, code, request.log);
    }

    return success({
      expiresInSeconds: 10 * 60,
      ...(env.NODE_ENV === "production" ? {} : { debugCode: code })
    });
  });

  app.post("/email/verify", { config: { rateLimit: { max: 20, timeWindow: "1 minute", keyGenerator: (r: FastifyRequest) => r.ip } } }, async (request) => {
    const body = emailVerifySchema.parse(request.body);
    const email = body.email.trim().toLowerCase();
    const codeRecord = await consumeEmailCode(email, body.code, "sign_in");

    const user = await findOrCreateEmailUser(email, codeRecord.name ?? undefined);
    return success(await issueSession(user));
  });

  app.get("/google/start", async (request, reply) => {
    const redirectUri =
      typeof request.query === "object" && request.query !== null && "redirectUri" in request.query
        ? String(request.query.redirectUri)
        : "";
    if (redirectUri !== "ai-companion://auth/google") {
      throw AppError.badRequest("A valid mobile redirectUri is required");
    }
    return reply.redirect(buildGoogleOAuthUrl(request, redirectUri));
  });

  app.get("/google/callback", async (request, reply) => {
    const query = request.query as { code?: string; state?: string; error?: string };
    if (query.error) {
      return redirectMobileError(reply, "Google sign-in was cancelled");
    }
    if (!query.code || !query.state) {
      throw AppError.badRequest("Google callback is missing code or state");
    }

    const state = verifyOAuthState(query.state);
    const profile = await exchangeGoogleOAuthCode(request, query.code);
    const user = await findOrCreateGoogleUser({
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.picture,
      googleSub: profile.sub
    });
    const mobileCode = await createMobileAuthCode(user);
    const redirectUrl = new URL(state.redirectUri);
    redirectUrl.searchParams.set("code", mobileCode);
    return reply.redirect(redirectUrl.toString());
  });

  app.post("/google/mobile/exchange", async (request) => {
    const body = googleExchangeSchema.parse(request.body);
    const codeHash = hashSecret("mobile-auth", body.code);
    const mobileCode = await MobileAuthCodeModel.findOneAndUpdate({
      codeHash,
      consumedAt: { $exists: false },
      expiresAt: { $gt: new Date() }
    }, { $set: { consumedAt: new Date() } }, { new: true });
    if (!mobileCode) {
      throw AppError.badRequest("Google sign-in code expired");
    }

    const user = await UserModel.findById(mobileCode.userId).lean<UserLike>();
    if (!user) {
      throw new AppError("User not found", "AUTHENTICATION_REQUIRED", 401);
    }
    return success(await issueSession(user));
  });

  app.post("/google", async (request) => {
    const body = googleTokenSchema.parse(request.body);
    const profile = await verifyGoogleIdToken(body.idToken);
    const user = await findOrCreateGoogleUser({
      email: profile.email,
      name: profile.name,
      avatarUrl: profile.picture,
      googleSub: profile.sub
    });
    return success(await issueSession(user));
  });

  app.post("/refresh", async (request) => {
    const body = refreshSchema.parse(request.body);
    return success(await rotateAuthSession(body.refreshToken));
  });

  app.post("/logout", async request => {
    const authed = await requireAuth(request);
    await revokeAuthSessions(authed.auth.userId, authed.auth.sessionId);
    return success({ signedOut: true });
  });
  app.post("/logout-all", async request => {
    const authed = await requireAuth(request);
    await revokeAuthSessions(authed.auth.userId);
    return success({ signedOut: true });
  });

  app.get("/me", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    return success(serializeUser(authed.auth.user));
  });
}

const issueSession = createAuthSession;

async function createMobileAuthCode(user: UserLike): Promise<string> {
  const code = randomBytes(32).toString("base64url");
  await MobileAuthCodeModel.create({
    codeHash: hashSecret("mobile-auth", code),
    userId: user._id,
    expiresAt: new Date(Date.now() + 2 * 60 * 1000)
  });
  return code;
}

function hashSecret(scope: string, value: string): string {
  return createHmac("sha256", env.JWT_SECRET)
    .update(`${scope}:${value}`)
    .digest("hex");
}

function isPlayStoreTestEmail(email: string): boolean {
  const testEmail = env.PLAY_STORE_TEST_EMAIL?.trim().toLowerCase();
  return Boolean(
    env.PLAY_STORE_TEST_LOGIN_ENABLED &&
      testEmail &&
      env.PLAY_STORE_TEST_OTP &&
      email === testEmail
  );
}


function redirectMobileError(reply: FastifyReply, message: string): FastifyReply {
  const redirectUrl = new URL("ai-companion://auth/google");
  redirectUrl.searchParams.set("error", message);
  return reply.redirect(redirectUrl.toString());
}
