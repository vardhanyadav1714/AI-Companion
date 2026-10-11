import type { FastifyRequest } from "fastify";
import mongoose from "mongoose";

import { AppError } from "../errors/app-error.js";
import { UserModel, type UserDocument } from "../models/user.model.js";
import { verifyAccessToken } from "../services/tokens.js";
import { requireActiveSession } from "../services/auth-sessions.js";
import { beginUserOperation } from "../services/user-operation.js";

export type AuthenticatedRequest = FastifyRequest & {
  authOperationId?: string;
  auth: {
    userId: string;
    user: UserDocument;
    sessionId: string;
  };
};

export async function requireAuth(request: FastifyRequest): Promise<AuthenticatedRequest> {
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!token) {
    throw new AppError("Authentication required", "AUTHENTICATION_REQUIRED", 401);
  }

  const payload = verifyAccessToken(token);
  if (!mongoose.Types.ObjectId.isValid(payload.sub)) {
    throw new AppError("Invalid auth token", "AUTHENTICATION_REQUIRED", 401);
  }
  await requireActiveSession(payload.sid, payload.sub);

  const user = await UserModel.findById(payload.sub);
  if (!user || user.deletionRequestedAt) {
    throw new AppError("User not found", "AUTHENTICATION_REQUIRED", 401);
  }

  const authenticated = request as AuthenticatedRequest;
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !authenticated.authOperationId) {
    authenticated.authOperationId = await beginUserOperation(payload.sub);
  }
  authenticated.auth = {
    userId: payload.sub,
    sessionId: payload.sid!,
    user: user.toObject() as UserDocument
  };
  return authenticated;
}
