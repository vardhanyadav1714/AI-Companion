import type { FastifyRequest } from "fastify";
import mongoose from "mongoose";

import { AppError } from "../errors/app-error.js";
import { UserModel, type UserDocument } from "../models/user.model.js";
import { verifyAccessToken } from "../services/tokens.js";

export type AuthenticatedRequest = FastifyRequest & {
  auth: {
    userId: string;
    user: UserDocument;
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

  const user = await UserModel.findById(payload.sub);
  if (!user) {
    throw new AppError("User not found", "AUTHENTICATION_REQUIRED", 401);
  }

  const authenticated = request as AuthenticatedRequest;
  authenticated.auth = {
    userId: payload.sub,
    user: user.toObject() as UserDocument
  };
  return authenticated;
}
