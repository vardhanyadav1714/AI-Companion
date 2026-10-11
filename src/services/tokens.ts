import { createHmac, timingSafeEqual } from "node:crypto";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";

type TokenUse = "access" | "refresh" | "account_deletion";

type TokenPayload = {
  sub: string;
  tokenUse: TokenUse;
  exp: number;
  sid?: string;
  jti?: string;
};

export type VerifiedToken = TokenPayload;

export function issueAccessToken(userId: string, sid?: string): string {
  return issueToken(userId, "access", env.JWT_ACCESS_TOKEN_TTL, sid ? { sid } : {});
}

export function issueRefreshToken(userId: string, session: { sid: string; jti: string; exp?: number } | undefined = undefined): string {
  return issueToken(userId, "refresh", env.JWT_REFRESH_TOKEN_TTL, session);
}

export function issueAccountDeletionToken(userId: string): string {
  return issueToken(userId, "account_deletion", env.ACCOUNT_DELETION_TOKEN_TTL);
}

export function verifyAccessToken(token: string): VerifiedToken {
  const payload = verifyToken(token);
  if (payload.tokenUse !== "access") {
    throw new AppError("Access token required", "AUTHENTICATION_REQUIRED", 401);
  }
  return payload;
}

export function verifyRefreshToken(token: string): VerifiedToken {
  const payload = verifyToken(token);
  if (payload.tokenUse !== "refresh") {
    throw new AppError("Refresh token required", "AUTHENTICATION_REQUIRED", 401);
  }
  return payload;
}

export function verifyAccountDeletionToken(token: string): VerifiedToken {
  const payload = verifyToken(token);
  if (payload.tokenUse !== "account_deletion") {
    throw new AppError("Account deletion token required", "AUTHENTICATION_REQUIRED", 401);
  }
  return payload;
}

function issueToken(userId: string, tokenUse: TokenUse, ttl: string, session: Partial<TokenPayload> = {}): string {
  const header = { alg: "HS256", typ: "JWT" };
  const payload: TokenPayload = {
    sub: userId,
    tokenUse,
    exp: Math.floor(Date.now() / 1000) + parseTtlSeconds(ttl),
    ...session
  };
  const unsigned = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  return `${unsigned}.${sign(unsigned)}`;
}

function verifyToken(token: string): TokenPayload {
  const parts = token.split(".");
  const [encodedHeader, encodedPayload, signature] = parts;
  if (parts.length !== 3 || !encodedHeader || !encodedPayload || !signature) {
    throw new AppError("Invalid auth token", "AUTHENTICATION_REQUIRED", 401);
  }

  const expected = sign(`${encodedHeader}.${encodedPayload}`);
  if (!constantTimeEqual(signature, expected)) {
    throw new AppError("Invalid auth token", "AUTHENTICATION_REQUIRED", 401);
  }

  try {
    const header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8"));
    if (header.alg !== "HS256" || header.typ !== "JWT") throw new Error();
  } catch { throw new AppError("Invalid auth token", "AUTHENTICATION_REQUIRED", 401); }

  const payload = parseTokenPayload(encodedPayload);
  if (payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new AppError("Auth token expired", "AUTHENTICATION_REQUIRED", 401);
  }
  return payload;
}

function parseTokenPayload(encodedPayload: string): TokenPayload {
  try {
    const decoded = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as Partial<TokenPayload>;
    if (
      typeof decoded.sub !== "string" ||
      !isTokenUse(decoded.tokenUse) ||
      typeof decoded.exp !== "number" ||
      !Number.isSafeInteger(decoded.exp) ||
      (decoded.sid !== undefined && (typeof decoded.sid !== "string" || !/^[a-f\d]{24}$/i.test(decoded.sid))) ||
      (decoded.jti !== undefined && (typeof decoded.jti !== "string" || decoded.jti.length > 100))
    ) {
      throw new Error("Invalid token payload");
    }
    return {
      sub: decoded.sub,
      tokenUse: decoded.tokenUse,
      exp: decoded.exp,
      ...(decoded.sid ? { sid: decoded.sid } : {}),
      ...(decoded.jti ? { jti: decoded.jti } : {})
    };
  } catch {
    throw new AppError("Invalid auth token", "AUTHENTICATION_REQUIRED", 401);
  }
}

function isTokenUse(value: unknown): value is TokenUse {
  return value === "access" || value === "refresh" || value === "account_deletion";
}

function sign(value: string): string {
  return createHmac("sha256", env.JWT_SECRET)
    .update(value)
    .digest("base64url");
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function constantTimeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function parseTtlSeconds(value: string): number {
  const match = /^(\d+)\s*([smhd])?$/.exec(value.trim());
  if (!match) return 900;
  const amount = Number(match[1]);
  const unit = match[2] ?? "s";
  const multipliers: Record<string, number> = {
    s: 1,
    m: 60,
    h: 60 * 60,
    d: 24 * 60 * 60
  };
  return amount * (multipliers[unit] ?? 1);
}
