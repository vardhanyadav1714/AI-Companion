import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { expect, it } from "vitest";

it("preserves rate-limit and body-size statuses without exposing framework details", async () => {
  process.env.JWT_SECRET = "http-error-test-secret-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost/test";
  process.env.MONGODB_DATABASE = "test";
  const { registerErrorHandler } = await import("./error-handler.js");
  const app = Fastify({ bodyLimit: 64 });
  registerErrorHandler(app);
  await app.register(rateLimit, { max: 1, timeWindow: "1 minute" });
  app.get("/limited", async () => ({}));
  app.post("/body", { config: { rateLimit: false } }, async () => ({}));
  try {
    await app.inject("/limited");
    const limited = await app.inject("/limited");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error.code).toBe("RATE_LIMITED");
    expect((await app.inject({ method: "POST", url: "/body", payload: { text: "x".repeat(100) } })).statusCode).toBe(413);
  } finally { await app.close(); }
});

it("never returns raw upstream diagnostics from operational server errors", async () => {
  process.env.JWT_SECRET = "http-error-test-secret-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost/test";
  process.env.MONGODB_DATABASE = "test";
  const { registerErrorHandler } = await import("./error-handler.js");
  const { AppError } = await import("../errors/app-error.js");
  const app = Fastify();
  registerErrorHandler(app);
  app.get("/upstream", async () => { throw AppError.serviceUnavailable("Please retry", {
    reason: "PROVIDER_HTTP_ERROR", upstreamStatus: 502, body: "private transcript", response: { token: "private token" }
  }); });
  try {
    const response = await app.inject("/upstream");
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain("private");
    expect(response.json().error.details).toEqual({ reason: "PROVIDER_HTTP_ERROR", upstreamStatus: 502 });
  } finally { await app.close(); }
});
