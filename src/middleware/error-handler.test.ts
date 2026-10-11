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
