import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { sarvamReplyLanguage, sarvamReplySpeaker } from "./speech-language.js";

it.each(["I had a rough day at work.", "That sounds difficult. I'm here to listen.", "Yes!", "I'd love to hear about your café visit."])("routes an English reply to English speech: %s", text => {
  expect(sarvamReplyLanguage(text, "english", "hi-IN")).toBe("en-IN");
});

it("does not change a short English reply to Hindi when no preference is saved", () => {
  expect(sarvamReplyLanguage("Yes!", undefined, "hi-IN")).toBe("en-IN");
});

it("keeps Hindi script and Roman Hinglish on Hindi speech", () => {
  expect(sarvamReplyLanguage("मैं तुम्हारी बात सुन रही हूँ।", undefined, "en-IN")).toBe("hi-IN");
  expect(sarvamReplyLanguage("Main tumhari baat samajh rahi hoon.", "roman-hinglish", "en-IN")).toBe("hi-IN");
});

it("preserves the configured regional-language voice for non-Latin scripts", () => {
  expect(sarvamReplyLanguage("நான் கேட்கிறேன்", "tamil", "ta-IN")).toBe("ta-IN");
});

it("uses a compatible English speaker while preserving the configured Hindi speaker", () => {
  expect(sarvamReplySpeaker("en-IN", "hi-IN", "priya")).toBe("ishita");
  expect(sarvamReplySpeaker("hi-IN", "hi-IN", "suhani")).toBe("suhani");
  expect(sarvamReplySpeaker("hi-IN", "en-IN", "ishita")).toBe("priya");
});

beforeAll(() => {
  Object.assign(process.env, { JWT_SECRET: "speech-routing-test-secret-long-enough", MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test" });
});
afterEach(() => vi.unstubAllGlobals());

it("sends the English language and speaker to Sarvam without changing global settings", async () => {
  const { env } = await import("../config/index.js");
  const { synthesizeCompanionSpeech } = await import("./speech.js");
  const original = { provider: env.TTS_PROVIDER, key: env.SARVAM_API_KEY, language: env.SARVAM_TTS_LANGUAGE_CODE, speaker: env.SARVAM_TTS_SPEAKER };
  try {
    Object.assign(env, { TTS_PROVIDER: "sarvam", SARVAM_API_KEY: "test-only", SARVAM_TTS_LANGUAGE_CODE: "hi-IN", SARVAM_TTS_SPEAKER: "priya" });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ audios: ["YQ=="] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await synthesizeCompanionSpeech("I'm glad you're here.", "eva", "english");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toMatchObject({ language_code: "en-IN", speaker: "ishita" });
    expect(env.SARVAM_TTS_LANGUAGE_CODE).toBe("hi-IN");
    expect(env.SARVAM_TTS_SPEAKER).toBe("priya");
  } finally {
    Object.assign(env, { TTS_PROVIDER: original.provider, SARVAM_API_KEY: original.key, SARVAM_TTS_LANGUAGE_CODE: original.language, SARVAM_TTS_SPEAKER: original.speaker });
  }
});
