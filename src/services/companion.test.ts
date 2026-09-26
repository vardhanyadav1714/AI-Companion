import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type * as companionModule from "./companion.js";
import type { env as Env } from "../config/index.js";

let companion: typeof companionModule;
let env: typeof Env;
const fetchMock = vi.fn();

beforeAll(async () => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";
  companion = await import("./companion.js");
  ({ env } = await import("../config/index.js"));
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  env.AI_API_BASE_URL = "https://provider.example/v1/";
  env.AI_API_KEY = "test-key";
  env.AI_MODEL = "test-model";
  env.AI_REPLY_RETRY_ENABLED = false;
});

afterEach(() => vi.unstubAllGlobals());

const completion = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));

describe("AI reply failures", () => {
  it("uses the provider reply and passes history with a request timeout", async () => {
    fetchMock.mockResolvedValue(completion("Tell me more about your day."));
    await expect(companion.generateEvaReply("hello", [{ role: "user", content: "I had an interview" }]))
      .resolves.toBe("Tell me more about your day.");
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://provider.example/v1/chat/completions");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(options.body).messages).toContainEqual({ role: "user", content: "I had an interview" });
  });

  it("rejects missing configuration instead of generating canned affection", async () => {
    env.AI_API_KEY = "";
    await expect(companion.generateEvaReply("I love you", [], [], "aria"))
      .rejects.toMatchObject({ statusCode: 503, details: { reason: "AI_NOT_CONFIGURED" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 402, 429, 500, 503])("does not disguise provider HTTP %s as a successful chat", async status => {
    fetchMock.mockResolvedValue(new Response("private provider details", { status }));
    await expect(companion.generateEvaReply("baby", [], [], "aria"))
      .rejects.toMatchObject({ statusCode: 503, details: { reason: "AI_PROVIDER_HTTP_ERROR", upstreamStatus: status } });
  });

  it.each(["", "  ", null, 123])("rejects empty or invalid content %s", async content => {
    fetchMock.mockResolvedValue(completion(content));
    await expect(companion.requestChatCompletion([], 0.6))
      .rejects.toMatchObject({ statusCode: 503, details: { reason: "AI_EMPTY_RESPONSE" } });
  });

  it("sanitizes network failures", async () => {
    fetchMock.mockRejectedValue(new Error("secret upstream URL"));
    await expect(companion.requestChatCompletion([], 0.6))
      .rejects.toMatchObject({ statusCode: 503, details: { reason: "AI_INVALID_RESPONSE_OR_NETWORK_ERROR" } });
  });

  it("handles malformed provider JSON", async () => {
    fetchMock.mockResolvedValue(new Response("not JSON"));
    await expect(companion.requestChatCompletion([], 0.6)).rejects.toMatchObject({ statusCode: 503 });
  });

  it("identifies timeouts", async () => {
    fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    await expect(companion.requestChatCompletion([], 0.6))
      .rejects.toMatchObject({ details: { reason: "AI_TIMEOUT" } });
  });

  it("keeps a safe generated answer when the style retry is disabled", async () => {
    fetchMock.mockResolvedValue(completion("Main samajhta hoon."));
    await expect(companion.generateEvaReply("hello", [])).resolves.toBe("Main samajhta hoon.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the first safe answer if an optional style retry fails", async () => {
    env.AI_REPLY_RETRY_ENABLED = true;
    fetchMock.mockResolvedValueOnce(completion("Main samajhta hoon."))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    await expect(companion.generateEvaReply("hello", [])).resolves.toBe("Main samajhta hoon.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
