import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import sensible from "@fastify/sensible";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { env } from "../config/index.js";
import { verifyAccessToken } from "../services/tokens.js";
import { forwardedClientIp } from "../utils/client-ip.js";

function parseCorsOrigins(rawOrigin: string): string[] {
  return rawOrigin
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export async function registerSecurityPlugins(app: FastifyInstance): Promise<void> {
  await app.register(sensible);

  await app.register(helmet, {
    global: true
  });

  await app.register(cors, {
    origin: parseCorsOrigins(env.CORS_ORIGIN),
    credentials: true
  });

  await app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_TIME_WINDOW,
    keyGenerator: rateLimitKey
  });
}

function rateLimitKey(request: FastifyRequest): string {
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (token) {
    try {
      return `user:${verifyAccessToken(token).sub}`;
    } catch {
      return `ip:${forwardedClientIp(request, env.WEB_PROXY_KEY)}`;
    }
  }
  return `ip:${forwardedClientIp(request, env.WEB_PROXY_KEY)}`;
}
