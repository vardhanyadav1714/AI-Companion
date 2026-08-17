import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { requireAuth } from "../middleware/auth.js";
import { UserModel } from "../models/user.model.js";
import { success } from "../utils/api-response.js";

const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  preferredName: z.string().trim().max(80).optional(),
  occupation: z.string().trim().max(120).optional()
});

export async function registerProfileRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    return success({
      displayName: authed.auth.user.name,
      preferredName: authed.auth.user.preferredName ?? "",
      occupation: authed.auth.user.occupation ?? ""
    });
  });

  app.put("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = profileUpdateSchema.parse(request.body);
    const update = {
      ...(body.displayName ? { name: body.displayName } : {}),
      ...(body.preferredName !== undefined ? { preferredName: body.preferredName } : {}),
      ...(body.occupation !== undefined ? { occupation: body.occupation } : {})
    };
    const user = await UserModel.findByIdAndUpdate(authed.auth.userId, update, {
      new: true
    });

    return success({
      displayName: user?.name ?? authed.auth.user.name,
      preferredName: user?.preferredName ?? "",
      occupation: user?.occupation ?? ""
    });
  });
}

