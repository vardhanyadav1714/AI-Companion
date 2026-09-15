import type { FastifyInstance } from "fastify";

import { getMongoHealth } from "../database/mongodb.js";
import { getAiProviderHealth } from "../services/companion.js";
import { getMemoryHealth } from "../services/companion-memory.js";
import { getEmbeddingProviderHealth } from "../services/embeddings.js";
import { getGooglePlayHealth } from "../services/google-play.js";
import { getFcmHealth } from "../services/notifications.js";
import { getSarvamHealth } from "../services/sarvam.js";
import { success } from "../utils/api-response.js";

export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async () => {
    const mongo = getMongoHealth();

    return success({
      status: mongo.connected ? "ok" : "degraded",
      service: "meri-gf-backend",
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      dependencies: {
        mongodb: mongo,
        ai: getAiProviderHealth(),
        embeddings: getEmbeddingProviderHealth(),
        memory: getMemoryHealth(),
        sarvam: getSarvamHealth(),
        fcm: getFcmHealth(),
        googlePlay: getGooglePlayHealth()
      }
    });
  });
}
