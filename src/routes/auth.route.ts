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
import { issueAccessToken, issueRefreshToken, verifyRefreshToken } from "../services/tokens.js";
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
  app.post("/email/start", async (request) => {
    const body = emailStartSchema.parse(request.body);
    const email = body.email.trim().toLowerCase();

    // Per-email cooldown so codes cannot be minted in a burst to amortize
    // the per-code attempt cap into a brute-force window.
    const latestCode = await EmailCodeModel.findOne({ email })
      .sort({ createdAt: -1 })
      .lean<{ createdAt: Date } | null>();
    if (latestCode && Date.now() - latestCode.createdAt.getTime() < OTP_REQUEST_COOLDOWN_MS) {
      throw new AppError(
        "Please wait a moment before requesting another code",
        "RATE_LIMITED",
        429
      );
    }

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

  app.post("/email/verify", async (request) => {
    const body = emailVerifySchema.parse(request.body);
    const email = body.email.trim().toLowerCase();
    const codeRecord = await EmailCodeModel.findOne({
      ...signInCodeFilter(email),
      expiresAt: { $gt: new Date() }
    }).sort({ createdAt: -1 });

    if (!codeRecord) {
      throw AppError.badRequest("Confirmation code expired or was not requested");
    }
    if (codeRecord.attempts >= 5) {
      throw AppError.badRequest("Too many confirmation attempts");
    }
    if (codeRecord.codeHash !== hashSecret(email, body.code)) {
      codeRecord.attempts += 1;
      await codeRecord.save();
      throw AppError.badRequest("Confirmation code is incorrect");
    }

    codeRecord.consumedAt = new Date();
    await codeRecord.save();

    const user = await findOrCreateEmailUser(email, codeRecord.name ?? undefined);
    return success(issueSession(user));
  });

  app.get("/google/start", async (request, reply) => {
    const redirectUri =
      typeof request.query === "object" && request.query !== null && "redirectUri" in request.query
        ? String(request.query.redirectUri)
        : "";
    if (!redirectUri.startsWith("ai-companion://auth/google")) {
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
    const mobileCode = await MobileAuthCodeModel.findOne({
      codeHash,
      consumedAt: { $exists: false },
      expiresAt: { $gt: new Date() }
    });
    if (!mobileCode) {
      throw AppError.badRequest("Google sign-in code expired");
    }
    mobileCode.consumedAt = new Date();
    await mobileCode.save();

    const user = await UserModel.findById(mobileCode.userId).lean<UserLike>();
    if (!user) {
      throw new AppError("User not found", "AUTHENTICATION_REQUIRED", 401);
    }
    return success(issueSession(user));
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
    return success(issueSession(user));
  });

  app.post("/refresh", async (request) => {
    const body = refreshSchema.parse(request.body);
    const payload = verifyRefreshToken(body.refreshToken);
    const user = await UserModel.findById(payload.sub).lean<UserLike>();
    if (!user) {
      throw new AppError("User not found", "AUTHENTICATION_REQUIRED", 401);
    }
    return success(issueSession(user));
  });

  app.get("/me", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    return success(serializeUser(authed.auth.user));
  });
}

function issueSession(user: UserLike) {
  const userId = user._id.toString();
  return {
    accessToken: issueAccessToken(userId),
    refreshToken: issueRefreshToken(userId),
    user: serializeUser(user)
  };
}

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

const OTP_REQUEST_COOLDOWN_MS = 45_000;

function redirectMobileError(reply: FastifyReply, message: string): FastifyReply {
  const redirectUrl = new URL("ai-companion://auth/google");
  redirectUrl.searchParams.set("error", message);
  return reply.redirect(redirectUrl.toString());
}
