import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { expect, it } from "vitest";
import { trustedProxySetting } from "./trusted-proxies.js";

it("rejects blanket trust and invalid/global proxy ranges in production", () => {
  expect(() => trustedProxySetting("", true, true)).toThrow("explicit");
  for (const raw of ["0.0.0.0/0", "::/0", "*", "1", "127.0.0.1/33", "::1/129", "localhost", "127.0.0.1/", "127.0.0.1/32/extra"]) {
    expect(() => trustedProxySetting(raw, false, true)).toThrow();
  }
  expect(trustedProxySetting("", false, true)).toBe(false);
});
it("separates clients behind a verified proxy and ignores spoofing from untrusted peers", async () => {
  const app = Fastify({ trustProxy: trustedProxySetting("192.0.2.10/32", false, true) });
  await app.register(rateLimit, { max: 1, timeWindow: "1 minute" });
  app.get("/limited", async request => ({ ip: request.ip }));
  try {
    for (const ip of ["203.0.113.1", "203.0.113.2"]) {
      const response = await app.inject({ url: "/limited", remoteAddress: "192.0.2.10", headers: { "x-forwarded-for": ip } });
      expect(response.statusCode).toBe(200);
      expect(response.json().ip).toBe(ip);
    }
    const first = await app.inject({ url: "/limited", remoteAddress: "198.51.100.9", headers: { "x-forwarded-for": "203.0.113.3" } });
    expect(first.json().ip).toBe("198.51.100.9");
    expect((await app.inject({ url: "/limited", remoteAddress: "198.51.100.9", headers: { "x-forwarded-for": "203.0.113.4" } })).statusCode).toBe(429);
  } finally { await app.close(); }
});
