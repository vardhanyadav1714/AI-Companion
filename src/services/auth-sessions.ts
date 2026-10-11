import { createHash, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { AppError } from "../errors/app-error.js";
import { AuthSessionModel } from "../models/auth-session.model.js";
import { UserModel } from "../models/user.model.js";
import { issueAccessToken, issueRefreshToken, verifyRefreshToken } from "./tokens.js";
import { serializeUser, type UserLike } from "./users.js";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const denied = () => new AppError("Please sign in again.", "AUTHENTICATION_REQUIRED", 401);

export async function createAuthSession(user: UserLike) {
  const userId = user._id.toString();
  if ((user as { deletionRequestedAt?: Date }).deletionRequestedAt) throw denied();
  const sid = new mongoose.Types.ObjectId().toString();
  const tokenId = randomUUID();
  const refreshToken = issueRefreshToken(userId, { sid, jti: tokenId });
  const { exp } = verifyRefreshToken(refreshToken);
  await AuthSessionModel.create({ _id: sid, userId, tokenId, refreshHash: hash(refreshToken), expiresAt: new Date(exp * 1000) });
  return { accessToken: issueAccessToken(userId, sid), refreshToken, user: serializeUser(user) };
}

export async function rotateAuthSession(token: string) {
  const payload = verifyRefreshToken(token);
  if (!payload.sid || !payload.jti) throw denied();
  const now = new Date();
  const nextId = randomUUID();
  const nextToken = issueRefreshToken(payload.sub, { sid: payload.sid, jti: nextId, exp: payload.exp });
  let session = await AuthSessionModel.findOneAndUpdate({ _id: payload.sid, userId: payload.sub,
    revokedAt: { $exists: false }, expiresAt: { $gt: now }, refreshHash: hash(token) },
    { $set: { tokenId: nextId, refreshHash: hash(nextToken), previousHash: hash(token), previousUntil: new Date(now.getTime() + 10_000) } }, { new: true });
  let refreshToken = nextToken;
  if (!session) {
    session = await AuthSessionModel.findOne({ _id: payload.sid, userId: payload.sub, revokedAt: { $exists: false }, expiresAt: { $gt: now } });
    if (!session) throw denied();
    if (session.previousHash === hash(token) && session.previousUntil && session.previousUntil > now) {
      // Parallel browser requests share the rotated result, not a plaintext stored token.
      refreshToken = issueRefreshToken(payload.sub, { sid: payload.sid, jti: session.tokenId, exp: payload.exp });
    } else {
      await AuthSessionModel.updateOne({ _id: payload.sid, userId: payload.sub }, { $set: { revokedAt: now } });
      throw denied();
    }
  }
  const user = await UserModel.findById(payload.sub).lean<UserLike>();
  if (!user || (user as { deletionRequestedAt?: Date }).deletionRequestedAt) throw denied();
  return { accessToken: issueAccessToken(payload.sub, payload.sid), refreshToken, user: serializeUser(user) };
}

export async function requireActiveSession(sid: string | undefined, userId: string): Promise<void> {
  if (!sid || !await AuthSessionModel.exists({ _id: sid, userId, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } })) throw denied();
}
export async function revokeAuthSessions(userId: string, sid?: string): Promise<void> {
  await AuthSessionModel.updateMany({ userId, ...(sid ? { _id: sid } : {}) }, { $set: { revokedAt: new Date() } });
}
