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
import { indiaBillingStates, resolvePlace } from "../services/places.js";

const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  preferredName: z.string().trim().max(80).optional(),
  occupation: z.string().trim().max(120).optional(),
  dateOfBirth: z.string().date().optional(),
  currentPlaceId: z.string().regex(/^\d{1,12}$/).optional(),
  useLocationForBilling: z.boolean().optional()
});

const billingAddressSchema = z.object({
  billingCountryCode: z.literal("IN"),
  billingAdministrativeArea: z.enum(indiaBillingStates)
}).strict();

export async function registerProfileRoutes(app: FastifyInstance): Promise<void> {
  app.get("/billing-address", async request => {
    const authed = await requireAuth(request);
    const profile = await UserProfileModel.findOne({ userId: authed.auth.userId })
      .select("billingCountryCode billingAdministrativeArea").lean();
    return success({
      billingCountryCode: profile?.billingCountryCode ?? null,
      billingAdministrativeArea: profile?.billingAdministrativeArea ?? null
    });
  });

  app.put("/billing-address", async request => {
    const authed = await requireAuth(request);
    const address = billingAddressSchema.parse(request.body);
    // Billing details stay out of companion memory and cannot target another account.
    await UserProfileModel.updateOne({ userId: authed.auth.userId }, { $set: address }, { upsert: true });
    return success(address);
  });

  app.get("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const profile = await UserProfileModel.findOne({ userId: authed.auth.userId }).select("currentLocation").lean();
    return success({
      displayName: authed.auth.user.name,
      preferredName: authed.auth.user.preferredName ?? "",
      occupation: authed.auth.user.occupation ?? "",
      dateOfBirth: authed.auth.user.dateOfBirth?.toISOString() ?? null,
      currentLocation: profile?.currentLocation ?? null
    });
  });

  app.put("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = profileUpdateSchema.parse(request.body);
    const place = body.currentPlaceId ? resolvePlace(body.currentPlaceId) : undefined;
    if (body.currentPlaceId && !place) throw AppError.badRequest("Select a valid city from the suggestions");
    if (body.useLocationForBilling && !place?.billingAdministrativeArea) {
      throw AppError.badRequest("Select an Indian city with a supported billing state");
    }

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
        ...(place ? { currentLocation: { placeId: place.id, label: place.label, city: place.city, state: place.state, countryCode: place.countryCode } } : {}),
        ...(body.useLocationForBilling && place ? { billingCountryCode: "IN", billingAdministrativeArea: place.billingAdministrativeArea } : {}),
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
      dateOfBirth: user?.dateOfBirth?.toISOString() ?? null,
      ...(place ? { currentLocation: place } : {})
    });
  });
}
