import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { env } from "../config/index.js";
import { requireAuth } from "../middleware/auth.js";
import { savePrivateMedia, readPrivateMedia, deletePrivateMedia } from "../services/media-storage.js";
import { success } from "../utils/api-response.js";

const params = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/i) });
export async function registerMediaRoutes(app: FastifyInstance) {
  app.post("/", { bodyLimit: Math.ceil(env.MEDIA_MAX_BYTES * 4 / 3) + 65536 }, async request => {
    const authed = await requireAuth(request);
    const body = z.object({ base64: z.string().min(1), mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]) }).parse(request.body);
    return success(await savePrivateMedia(authed.auth.userId, body.base64, body.mimeType));
  });
  app.get("/:id", async (request, reply) => {
    const authed = await requireAuth(request);
    const { id } = params.parse(request.params);
    const media = await readPrivateMedia(authed.auth.userId, id);
    return reply.header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff")
      .header("Content-Length", media.size).type(media.mimeType).send(media.stream);
  });
  app.delete("/:id", async request => {
    const authed = await requireAuth(request);
    const { id } = params.parse(request.params);
    await deletePrivateMedia(authed.auth.userId, id);
    return success({ deleted: true });
  });
}
