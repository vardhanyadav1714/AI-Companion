import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type * as proactiveModule from "./proactive-messages.js";
import type { env as Env } from "../config/index.js";

let evaluateProactiveEligibility: typeof proactiveModule.evaluateProactiveEligibility;
let proactive: typeof proactiveModule;
let env: typeof Env;

beforeAll(async () => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";

  ({ evaluateProactiveEligibility } = await import("./proactive-messages.js"));
  proactive = await import("./proactive-messages.js");
  ({ env } = await import("../config/index.js"));
});

afterEach(() => vi.unstubAllGlobals());

describe("natural proactive messages", () => {
  const input = {
    companionId: "riya", personalityMode: "natural", userName: "Tester", inactiveHours: 8,
    history: [{ role: "user" as const, content: "I am choosing a book for the weekend" },
      { role: "assistant" as const, content: "Mystery or something lighter?" }], memories: []
  };
  function provider(content: string) {
    env.AI_API_BASE_URL = "https://provider.example/v1";
    env.AI_API_KEY = "test-key";
    env.AI_MODEL = "test-model";
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] })));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }
  it("keeps the latest user language and makes generation instructions system context", async () => {
    const fetchMock = provider("Did you settle on a book?");
    expect(await proactive.generateProactiveReply(input)).toBe("Did you settle on a book?");
    const messages = JSON.parse(fetchMock.mock.calls[0]![1].body).messages;
    expect(messages.filter((message: { role: string }) => message.role === "user")).toEqual([input.history[0]]);
    expect(messages.at(-1).role).toBe("system");
    expect(messages.at(-2).role).toBe("system");
    expect(messages.at(-2).content).toContain("A question is optional");
    expect(messages.at(-1).content).toContain("Required language mode");
    expect(messages.at(-1).content).not.toContain("Tester has not messaged");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it.each(["SKIP", "Mystery or something lighter?", "Kya tum ghar par ho?"])("suppresses skipped, duplicate, or wrong-language output: %s", async reply => {
    provider(reply);
    expect(await proactive.generateProactiveReply(input)).toBeNull();
  });
  it("does not send a canned notification after a provider error", async () => {
    const fetchMock = provider("unused");
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(await proactive.generateProactiveReply(input)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("does not send a canned notification without a provider", async () => {
    const fetchMock = provider("unused");
    env.AI_API_KEY = "";
    expect(await proactive.generateProactiveReply(input)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    "I need some space. Please do not send me check-ins.",
    "Good night, I am going to sleep now. Talk later.",
    "My father died yesterday. I do not want to talk about it anymore.",
    "abhi baat nahi karni, baad mein baat karte hain",
    "I picked the comedy novel. Problem solved, thanks!",
    "That's all, thank you.",
    "अभी बात नहीं करनी, बाद में बात करेंगे।",
    "இப்போது பேச வேண்டாம், பிறகு பேசலாம்."
  ])("respects a pause without asking the model to decide: %s", async content => {
    const fetchMock = provider("This must not be sent");
    const history = [{ role: "user" as const, content }];
    expect(proactive.shouldSkipProactive(history)).toBe(true);
    expect(await proactive.generateProactiveReply({ ...input, history })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("permits a check-in after the user reopens a previously paused chat", () => {
    expect(proactive.shouldSkipProactive([
      { role: "user", content: "I am back, help me choose a book" },
      { role: "assistant", content: "Good night" },
      { role: "user", content: "Good night" }
    ])).toBe(false);
    expect(proactive.userPausedConversation("I am reading about space travel")).toBe(false);
  });
  it("waits for a user response after an unanswered check-in", () => {
    const checkIn = { role: "assistant" as const, content: "Still choosing?", metadata: { proactive: true } };
    expect(proactive.shouldSkipProactive([checkIn, ...[...input.history].reverse()])).toBe(true);
    expect(proactive.shouldSkipProactive([{ role: "user", content: "I picked one" }, checkIn])).toBe(false);
    expect(proactive.shouldSkipProactive([{ role: "assistant", content: "Hello" }])).toBe(true);
    expect(proactive.shouldSkipProactive([{ role: "assistant", content: "Hi", metadata: { kind: "proactive" } }, input.history[0]!])).toBe(true);
  });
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
