import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { failure } from "../utils/api-response.js";

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) => {
    request.log.warn(
      {
        method: request.method,
        url: request.url.split("?")[0]
      },
      "Route not found"
    );

    return reply.status(404).send(failure("NOT_FOUND", "Route not found"));
  });

  app.setErrorHandler((error, request, reply) => {
    return handleError(error, request, reply);
  });
}

function handleError(error: unknown, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (error instanceof AppError) {
    const details = error.statusCode >= 500 ? safeProviderDiagnostics(error.details) : error.details;
    request.log.warn(
      {
        code: error.code,
        statusCode: error.statusCode,
        ...(error.statusCode >= 500 ? { details } : {})
      },
      error.message
    );

    return reply.status(error.statusCode).send(failure(error.code, error.message, details));
  }

  if (error instanceof ZodError) {
    return reply.status(400).send(
      failure(
        "VALIDATION_ERROR",
        "Request validation failed",
        error.flatten()
      )
    );
  }

  if (isFastifyValidationError(error)) {
    return reply.status(400).send(
      failure(
        "VALIDATION_ERROR",
        "Request validation failed",
        env.NODE_ENV === "production" ? undefined : error.validation
      )
    );
  }

  if (typeof error === "object" && error !== null && "statusCode" in error) {
    const status = Number(error.statusCode);
    if (status === 429) return reply.status(429).send(failure("RATE_LIMITED", "Too many requests. Please try again shortly."));
    if (status === 413) return reply.status(413).send(failure("BAD_REQUEST", "The uploaded content is too large."));
    if ("code" in error && typeof error.code === "string" && error.code.startsWith("FST_ERR_") && status >= 400 && status < 500) return reply.status(status).send(failure("BAD_REQUEST", "Request could not be accepted."));
  }

  request.log.error(
    {
      err: error
    },
    "Unhandled server error"
  );

  return reply.status(500).send(
    failure(
      "INTERNAL_SERVER_ERROR",
      "Internal server error",
      env.NODE_ENV === "production" ? undefined : { message: getErrorMessage(error) }
    )
  );
}

function safeProviderDiagnostics(details: unknown): unknown {
  if (!details || typeof details !== "object") return undefined;
  const value = details as { reason?: unknown; upstreamStatus?: unknown };
  const reason = typeof value.reason === "string" && /^[A-Z0-9_]{1,64}$/.test(value.reason) ? value.reason : undefined;
  const upstreamStatus = Number.isInteger(value.upstreamStatus) && Number(value.upstreamStatus) >= 100 && Number(value.upstreamStatus) <= 599
    ? value.upstreamStatus : undefined;
  return reason || upstreamStatus ? { ...(reason ? { reason } : {}), ...(upstreamStatus ? { upstreamStatus } : {}) } : undefined;
}

function isFastifyValidationError(error: unknown): error is { validation: unknown } {
  return typeof error === "object" && error !== null && "validation" in error && Boolean(error.validation);
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return "Unknown error";
}
