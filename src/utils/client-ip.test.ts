import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { expect, it } from "vitest";
import { forwardedClientIp } from "./client-ip.js";

const key = "private-web-proxy-key-for-this-test-only";

it("ignores forged, missing, duplicated, malformed and disabled forwarding", () => {
  for (const headers of [
    { "x-eva-client-ip": "203.0.113.1" },
    { "x-eva-client-ip": "203.0.113.1", "x-eva-proxy-key": "forged" },
    { "x-eva-client-ip": "203.0.113.1, 203.0.113.2", "x-eva-proxy-key": key },
    { "x-eva-client-ip": "not-an-ip", "x-eva-proxy-key": key },
    { "x-eva-client-ip": ["203.0.113.1"], "x-eva-proxy-key": key }
  ]) expect(forwardedClientIp({ ip: "192.0.2.10", headers }, key)).toBe("192.0.2.10");
  expect(forwardedClientIp({ ip: "192.0.2.10", headers: { "x-eva-client-ip": "203.0.113.1", "x-eva-proxy-key": key } }, "")).toBe("192.0.2.10");
});

it("keeps web users' budgets separate while refusing unauthenticated spoofing", async () => {
  const app = Fastify();
  await app.register(rateLimit, { max: 1, timeWindow: "1 minute", keyGenerator: request => forwardedClientIp(request, key) });
  app.get("/limited", async request => ({ ip: forwardedClientIp(request, key) }));
  try {
    for (const ip of ["203.0.113.1", "2001:db8::2"]) {
      const response = await app.inject({ url: "/limited", remoteAddress: "192.0.2.10", headers: { "x-eva-client-ip": ip, "x-eva-proxy-key": key } });
      expect(response.statusCode).toBe(200); expect(response.json().ip).toBe(ip);
    }
    expect((await app.inject({ url: "/limited", remoteAddress: "192.0.2.10", headers: { "x-eva-client-ip": "203.0.113.3" } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/limited", remoteAddress: "192.0.2.10", headers: { "x-eva-client-ip": "203.0.113.4" } })).statusCode).toBe(429);
  } finally { await app.close(); }
});
