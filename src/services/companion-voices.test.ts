import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { env as Env } from "../config/index.js";
import type * as Speech from "./speech.js";

let env: typeof Env;
let speech: typeof Speech;
beforeAll(async () => {
  process.env.JWT_SECRET = "companion-voice-isolated-test-secret";
  process.env.MONGODB_URI = "mongodb://localhost/test";
  process.env.MONGODB_DATABASE = "test";
  ({ env } = await import("../config/index.js"));
  speech = await import("./speech.js");
});
beforeEach(() => {
  env.TTS_PROVIDER = "sarvam";
  env.SARVAM_API_KEY = "test-only";
  env.SARVAM_TTS_MODEL = "bulbul:v3";
  env.SARVAM_TTS_SPEAKER = "priya";
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => new Response(JSON.stringify({audios:["YQ=="]}), {status:200})));
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["eva", "priya"], ["aria", "shreya"], ["nova", "ishita"],
  ["riya", "simran"], ["mira", "neha"], ["sera", "pooja"],
  ["custom_0123456789abcdef01234567", "priya"], ["unknown", "priya"],
  ["__proto__", "priya"], ["constructor", "priya"], [undefined, "priya"]
])("routes %s to %s in exactly one request", async (id, speaker) => {
  await expect(speech.synthesizeCompanionSpeech("Hello", id)).resolves.toMatchObject({audioBase64:"YQ=="});
  expect(fetch).toHaveBeenCalledTimes(1);
  const body = JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string);
  expect(body).toMatchObject({speaker, model:"bulbul:v3", text:"Hello"});
});

it("keeps the configured default for custom companions", async () => {
  env.SARVAM_TTS_SPEAKER = "ritu";
  await speech.synthesizeCompanionSpeech("Hello", "custom_0123456789abcdef01234567");
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string).speaker).toBe("ritu");
});

it("does not send v3 speaker IDs to another model", async () => {
  env.SARVAM_TTS_MODEL = "bulbul:v2";
  env.SARVAM_TTS_SPEAKER = "anushka";
  await speech.synthesizeCompanionSpeech("Hello", "riya");
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string)).toMatchObject({speaker:"anushka", model:"bulbul:v2"});
});

it("does not change the alternate OpenAI provider", async () => {
  env.TTS_PROVIDER = "openai";
  env.OPENAI_TTS_API_KEY = "test-only";
  await speech.synthesizeCompanionSpeech("Hello", "riya");
  expect(vi.mocked(fetch).mock.calls[0]![0]).toBe("https://api.openai.com/v1/audio/speech");
  expect(JSON.parse(vi.mocked(fetch).mock.calls[0]![1]!.body as string).voice).toBe(env.OPENAI_TTS_VOICE);
});
