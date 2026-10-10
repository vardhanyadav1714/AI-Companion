import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { DeviceTokenModel } from "../models/device-token.model.js";
import { success } from "../utils/api-response.js";

const MAX_DEVICES_PER_USER = 10;

const deviceRegisterSchema = z.object({
  token: z.string().trim().min(16).max(4096),
  supportsNotificationActions: z.boolean().optional().default(false),
  platform: z.enum(["android", "ios"]).optional().default("android")
});

export async function registerDeviceRoutes(app: FastifyInstance): Promise<void> {
  app.post("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = deviceRegisterSchema.parse(request.body);

    await DeviceTokenModel.findOneAndUpdate(
      { token: body.token },
      {
        $set: {
          userId: authed.auth.userId,
          platform: body.platform,
          supportsNotificationActions: body.supportsNotificationActions,
          lastSeenAt: new Date()
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    await pruneExtraDevices(authed.auth.userId);

    return success({ registered: true });
  });

  app.delete("/:token", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const { token } = (request.params as { token?: string }) ?? {};

    if (!token) {
      throw AppError.badRequest("Device token is required");
    }

    await DeviceTokenModel.deleteOne({
      userId: authed.auth.userId,
      token
    });

    return success({ removed: true });
  });
}

async function pruneExtraDevices(userId: string): Promise<void> {
  const devices = await DeviceTokenModel.find({ userId })
    .sort({ updatedAt: -1 })
    .select("_id")
    .lean<{ _id: unknown }[]>();

  if (devices.length <= MAX_DEVICES_PER_USER) return;

  const extraIds = devices.slice(MAX_DEVICES_PER_USER).map((device) => device._id);
  await DeviceTokenModel.deleteMany({ _id: { $in: extraIds } });
}
