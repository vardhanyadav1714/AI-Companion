import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";

import { env } from "./config/index.js";
import { registerErrorHandler } from "./middleware/error-handler.js";
import { registerSecurityPlugins } from "./plugins/security.js";
import { registerRoutes } from "./routes/index.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: env.TRUST_PROXY,
    logger: {
      level: env.LOG_LEVEL,
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "res.headers.set-cookie",
          "*.password",
          "*.token",
          "*.secret",
          "*.apiKey",
          "*.authorization"
        ],
        censor: "[redacted]"
      }
    },
    requestIdHeader: "x-request-id",
    genReqId: () => randomUUID(),
    bodyLimit: 1_048_576
  });

  registerErrorHandler(app);
  await registerSecurityPlugins(app);
  await registerRoutes(app);

  return app;
}
