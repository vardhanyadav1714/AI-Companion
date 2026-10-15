import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { env as Env } from "../config/index.js";
import type * as speechModule from "./speech.js";
import type * as sarvamModule from "./sarvam.js";

let env: typeof Env;
let speech: typeof speechModule;
let sarvam: typeof sarvamModule;
beforeAll(async () => {
  process.env.JWT_SECRET = "speech-test-secret-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost/test";
  process.env.MONGODB_DATABASE = "test";
  ({ env } = await import("../config/index.js"));
  speech = await import("./speech.js");
  sarvam = await import("./sarvam.js");
});
afterEach(() => vi.unstubAllGlobals());

it.each(["groq", "openai", "sarvam-stt", "sarvam-tts"])("discards raw %s diagnostic bodies", async provider => {
  env.GROQ_API_KEY = "test-only";
  env.OPENAI_TTS_API_KEY = "test-only";
  env.SARVAM_API_KEY = "test-only";
  env.STT_PROVIDER = "groq";
  env.TTS_PROVIDER = "openai";
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private user transcript and credential", { status: 502 })));
  const operation = provider === "groq" ? speech.transcribeUserAudio("YQ==", "audio/wav")
    : provider === "openai" ? speech.synthesizeCompanionSpeech("hello")
    : provider === "sarvam-stt" ? sarvam.transcribeWithSarvam("YQ==", "audio/wav")
    : sarvam.synthesizeWithSarvam("hello");
  await expect(operation).rejects.toMatchObject({ statusCode: 503, details: { upstreamStatus: 502 } });
  await expect(operation).rejects.not.toHaveProperty("details.body");
});
