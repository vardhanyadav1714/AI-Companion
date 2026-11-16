import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { companionSarvamVoice } from "./companion-voices.js";
import type { ResponseLanguageMode } from "./companion-prompt.js";
import { sarvamReplyLanguage, sarvamReplySpeaker } from "./speech-language.js";
import {
  synthesizeWithSarvam,
  transcribeWithSarvam,
  type SarvamSpeech,
  type SarvamTranscription
} from "./sarvam.js";

export type SpeechTranscription = SarvamTranscription;
export type CompanionSpeech = SarvamSpeech;

/**
 * Speech-to-text router. Groq's Whisper large-v3-turbo bills ~$0.04/hour
 * (about 90% cheaper than Sarvam Saaras) with 99+ languages; Sarvam stays
 * available as the default and as the fallback when Groq is unconfigured.
 */
export async function transcribeUserAudio(
  audioBase64: string,
  mimeType: string
): Promise<SpeechTranscription> {
  if (env.STT_PROVIDER === "groq") {
    if (!env.GROQ_API_KEY.trim()) {
      throw AppError.serviceUnavailable("Groq speech-to-text is not configured");
    }
    return transcribeWithGroq(audioBase64, mimeType);
  }
  return transcribeWithSarvam(audioBase64, mimeType);
}

/**
 * Text-to-speech router. Sarvam Bulbul is the default (best Indian
 * expressiveness at ₹3/1k chars); OpenAI gpt-4o-mini-tts is the
 * instructable-emotion alternative.
 */
export async function synthesizeCompanionSpeech(text: string, companionId?: string, languageMode?: ResponseLanguageMode): Promise<CompanionSpeech> {
  if (env.TTS_PROVIDER === "openai") {
    if (!env.OPENAI_TTS_API_KEY.trim()) {
      throw AppError.serviceUnavailable("OpenAI speech synthesis is not configured");
    }
    return synthesizeWithOpenAI(text);
  }
  const language = languageMode === undefined ? env.SARVAM_TTS_LANGUAGE_CODE
    : sarvamReplyLanguage(text, languageMode, env.SARVAM_TTS_LANGUAGE_CODE);
  const voice = companionSarvamVoice(companionId);
  const speaker = env.SARVAM_TTS_MODEL === "bulbul:v3"
    ? sarvamReplySpeaker(language, env.SARVAM_TTS_LANGUAGE_CODE, voice) : voice;
  return synthesizeWithSarvam(text, speaker, language);
}

async function transcribeWithGroq(audioBase64: string, mimeType: string): Promise<SpeechTranscription> {
  const audioBuffer = Buffer.from(audioBase64, "base64");
  if (!audioBuffer.length) {
    throw AppError.badRequest("Audio payload is empty");
  }

  const form = new FormData();
  form.append(
    "file",
    new Blob([toArrayBuffer(audioBuffer)], { type: mimeType || "audio/mp4" }),
    `voice-note.${extensionForMime(mimeType)}`
  );
  form.append("model", env.GROQ_STT_MODEL);
  form.append("response_format", "json");

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(30_000)
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw AppError.serviceUnavailable("Speech transcription failed", {
      reason: "STT_PROVIDER_HTTP_ERROR",
      upstreamStatus: response.status
    });
  }

  const payload = (await response.json()) as { text?: string };
  const transcript = payload.text?.trim() ?? "";
  if (!transcript) {
    throw AppError.badRequest("We could not hear that clearly. Please try again.");
  }

  return { transcript };
}

async function synthesizeWithOpenAI(text: string): Promise<CompanionSpeech> {
  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENAI_TTS_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: env.OPENAI_TTS_MODEL,
      voice: env.OPENAI_TTS_VOICE,
      input: text.slice(0, 3000),
      ...(env.OPENAI_TTS_INSTRUCTIONS ? { instructions: env.OPENAI_TTS_INSTRUCTIONS } : {}),
      response_format: "mp3"
    }),
    signal: AbortSignal.timeout(30_000)
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw AppError.serviceUnavailable("Speech synthesis failed", {
      reason: "TTS_PROVIDER_HTTP_ERROR",
      upstreamStatus: response.status
    });
  }

  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) {
    throw AppError.serviceUnavailable("Speech synthesis returned no audio");
  }

  return {
    audioBase64: audio.toString("base64"),
    mimeType: "audio/mpeg"
  };
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(arrayBuffer).set(buffer);
  return arrayBuffer;
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("webm")) return "webm";
  return "m4a";
}
