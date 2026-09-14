import { beforeAll, describe, expect, it } from "vitest";
import type * as proactiveModule from "./proactive-messages.js";

let evaluateProactiveEligibility: typeof proactiveModule.evaluateProactiveEligibility;

beforeAll(async () => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";

  ({ evaluateProactiveEligibility } = await import("./proactive-messages.js"));
});

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

function hoursAgo(hours: number, from: Date): Date {
  return new Date(from.getTime() - hours * HOUR_MS);
}

describe("evaluateProactiveEligibility", () => {
  const now = new Date("2026-09-13T10:00:00.000Z");

  it("is not eligible before the inactivity threshold", () => {
    const result = evaluateProactiveEligibility({
      lastMessageAt: hoursAgo(2, now),
      now
    });
    expect(result).toEqual({ eligible: false, reason: "not_inactive_long_enough" });
  });

  it("is eligible right after 8 hours of silence", () => {
    const result = evaluateProactiveEligibility({
      lastMessageAt: hoursAgo(8, now),
      now
    });
    expect(result).toEqual({ eligible: true, reason: "eligible" });
  });

  it("respects the daily limit after a recent proactive message", () => {
    const result = evaluateProactiveEligibility({
      lastMessageAt: hoursAgo(20, now),
      lastProactiveAt: hoursAgo(10, now),
      now
    });
    expect(result).toEqual({ eligible: false, reason: "daily_limit_not_reached" });
  });

  it("is eligible again once the daily limit has passed", () => {
    const result = evaluateProactiveEligibility({
      lastMessageAt: hoursAgo(30, now),
      lastProactiveAt: hoursAgo(25, now),
      now
    });
    expect(result).toEqual({ eligible: true, reason: "eligible" });
  });

  it("skips users idle beyond the max idle window when configured", () => {
    const result = evaluateProactiveEligibility({
      lastMessageAt: hoursAgo(24 * 30, now),
      now,
      maxIdleMs: 7 * DAY_MS
    });
    expect(result).toEqual({ eligible: false, reason: "idle_too_long" });
  });
});
