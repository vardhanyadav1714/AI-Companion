import type { FastifyInstance } from "fastify";

import { env } from "../config/index.js";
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

    // Dependency details (provider hosts, model names, internal URLs) stay in
    // non-production only; the public endpoint exposes just liveness.
    const dependencies =
      env.NODE_ENV === "production"
        ? undefined
        : {
            mongodb: mongo,
            ai: getAiProviderHealth(),
            embeddings: getEmbeddingProviderHealth(),
            memory: getMemoryHealth(),
            sarvam: getSarvamHealth(),
            fcm: getFcmHealth(),
            googlePlay: getGooglePlayHealth()
          };

    return success({
      status: mongo.connected ? "ok" : "degraded",
      service: "meri-gf-backend",
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      ...(dependencies ? { dependencies } : {})
    });
  });
}
