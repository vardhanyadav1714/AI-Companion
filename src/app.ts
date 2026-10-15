import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";

import { env } from "./config/index.js";
import { registerErrorHandler } from "./middleware/error-handler.js";
import { registerSecurityPlugins } from "./plugins/security.js";
import { registerRoutes } from "./routes/index.js";
import type { AuthenticatedRequest } from "./middleware/auth.js";
import { finishUserOperation } from "./services/user-operation.js";
import { requestLogFields } from "./utils/request-log.js";
import { trustedProxySetting } from "./utils/trusted-proxies.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    trustProxy: trustedProxySetting(env.TRUST_PROXY_CIDRS, env.TRUST_PROXY, env.NODE_ENV === "production"),
    logger: {
      level: env.LOG_LEVEL,
      serializers: { req: requestLogFields },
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
  app.addHook("onResponse", async request => {
    const id = (request as AuthenticatedRequest).authOperationId;
    if (id) await finishUserOperation(id).catch(error => request.log.error({ err: error }, "Could not release user operation"));
  });
  await registerSecurityPlugins(app);
  await registerRoutes(app);

  return app;
}
