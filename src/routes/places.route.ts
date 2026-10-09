import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { searchPlaces } from "../services/places.js";
import { success } from "../utils/api-response.js";

export async function registerPlaceRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } }, async request => {
    await requireAuth(request);
    const { q } = z.object({ q: z.string().trim().min(2).max(80) }).parse(request.query);
    return success({ places: searchPlaces(q), attribution: "GeoNames (CC BY 4.0)", attributionUrl: "https://www.geonames.org/" });
  });
}
