import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { UserModel } from "../models/user.model.js";
import { UserProfileModel } from "../models/user-profile.model.js";
import { syncProfileMemory } from "../services/companion-memory.js";
import { serializeUser } from "../services/users.js";
import { ageFromDate } from "../services/users.js";
import { success } from "../utils/api-response.js";

const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  preferredName: z.string().trim().max(80).optional(),
  occupation: z.string().trim().max(120).optional(),
  dateOfBirth: z.string().date().optional()
});

export async function registerProfileRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    return success({
      displayName: authed.auth.user.name,
      preferredName: authed.auth.user.preferredName ?? "",
      occupation: authed.auth.user.occupation ?? "",
      dateOfBirth: authed.auth.user.dateOfBirth?.toISOString() ?? null
    });
  });

  app.put("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = profileUpdateSchema.parse(request.body);

    let dateOfBirth: Date | undefined;
    if (body.dateOfBirth !== undefined) {
      const parsed = new Date(`${body.dateOfBirth}T00:00:00.000Z`);
      if (Number.isNaN(parsed.getTime())) {
        throw AppError.badRequest("dateOfBirth must be a valid date (YYYY-MM-DD)");
      }
      if (parsed.getTime() > Date.now()) {
        throw AppError.badRequest("dateOfBirth cannot be in the future");
      }
      if (ageFromDate(parsed) < env.MINIMUM_USER_AGE) {
        throw AppError.ageRestricted(env.MINIMUM_USER_AGE);
      }
      dateOfBirth = parsed;
    }

    const update = {
      ...(body.displayName ? { name: body.displayName } : {}),
      ...(body.preferredName !== undefined ? { preferredName: body.preferredName } : {}),
      ...(body.occupation !== undefined ? { occupation: body.occupation } : {}),
      ...(dateOfBirth ? { dateOfBirth } : {})
    };
    const user = await UserModel.findByIdAndUpdate(authed.auth.userId, update, {
      new: true
    });

    if (!user) throw AppError.notFound("User not found");
    await UserProfileModel.updateOne({ userId: authed.auth.userId }, {
      $set: {
        preferredName: user.preferredName || user.name,
        occupation: user.occupation || "",
        dateOfBirth: user.dateOfBirth,
        ...(dateOfBirth ? { onboardingCompletedAt: new Date() } : {})
      },
      $unset: { memorySyncedAt: 1 }
    }, { upsert: true });
    await syncProfileMemory(authed.auth.userId);

    return success({
      ...serializeUser(user),
      displayName: user?.name ?? authed.auth.user.name,
      preferredName: user?.preferredName ?? "",
      occupation: user?.occupation ?? "",
      dateOfBirth: user?.dateOfBirth?.toISOString() ?? null
    });
  });
}
