import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";

export type SarvamTranscription = {
  transcript: string;
  languageCode?: string;
  requestId?: string;
};

export type SarvamSpeech = {
  audioBase64: string;
  mimeType: string;
  requestId?: string;
};

type SarvamSttResponse = {
  request_id?: string | null;
  transcript?: string;
  language_code?: string | null;
};

type SarvamTtsResponse = {
  request_id?: string | null;
  audios?: string[];
};

// Voice calls block the request on STT + LLM + TTS; a hung Sarvam endpoint
// must fail the request instead of stalling the client indefinitely.
const SARVAM_TIMEOUT_MS = 30_000;

export function getSarvamHealth() {
  return {
    configured: Boolean(env.SARVAM_API_KEY.trim()),
    baseUrlHost: getUrlHost(env.SARVAM_API_BASE_URL),
    sttModel: env.SARVAM_STT_MODEL,
    sttMode: env.SARVAM_STT_MODE,
    sttLanguageCode: env.SARVAM_STT_LANGUAGE_CODE,
    ttsModel: env.SARVAM_TTS_MODEL,
    ttsLanguageCode: env.SARVAM_TTS_LANGUAGE_CODE,
    ttsSpeaker: env.SARVAM_TTS_SPEAKER,
    ttsCodec: env.SARVAM_TTS_CODEC
  };
}

export async function transcribeWithSarvam(
  audioBase64: string,
  mimeType: string
): Promise<SarvamTranscription> {
  ensureSarvamConfigured();

  const audioBuffer = Buffer.from(audioBase64, "base64");
  if (!audioBuffer.length) {
    throw AppError.badRequest("Audio payload is empty");
  }

  const form = new FormData();
  const blob = new Blob([toArrayBuffer(audioBuffer)], { type: mimeType || "audio/mp4" });
  form.append("file", blob, `voice-message.${extensionForMime(mimeType)}`);
  form.append("model", env.SARVAM_STT_MODEL);
  form.append("mode", env.SARVAM_STT_MODE);
  if (env.SARVAM_STT_LANGUAGE_CODE) {
    form.append("language_code", env.SARVAM_STT_LANGUAGE_CODE);
  }

  const response = await fetch(`${sarvamBaseUrl()}/speech-to-text`, {
    method: "POST",
    headers: {
      "api-subscription-key": env.SARVAM_API_KEY
    },
    body: form,
    signal: AbortSignal.timeout(SARVAM_TIMEOUT_MS)
  });

  if (!response.ok) {
    throw await sarvamRequestError(response, "Sarvam transcription failed");
  }

  const payload = (await response.json()) as SarvamSttResponse;
  const transcript = payload.transcript?.trim() ?? "";
  if (!transcript) {
    throw AppError.badRequest("Sarvam could not detect speech in the audio");
  }

  return {
    transcript,
    ...(payload.language_code ? { languageCode: payload.language_code } : {}),
    ...(payload.request_id ? { requestId: payload.request_id } : {})
  };
}

export async function synthesizeWithSarvam(
  text: string, speaker = env.SARVAM_TTS_SPEAKER, languageCode = env.SARVAM_TTS_LANGUAGE_CODE
): Promise<SarvamSpeech> {
  ensureSarvamConfigured();

  const response = await fetch(`${sarvamBaseUrl()}/text-to-speech`, {
    method: "POST",
    headers: {
      "api-subscription-key": env.SARVAM_API_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      text: text.slice(0, 2400),
      language_code: languageCode,
      speaker,
      model: env.SARVAM_TTS_MODEL,
      speech_sample_rate: env.SARVAM_TTS_SAMPLE_RATE,
      output_audio_codec: env.SARVAM_TTS_CODEC,
      pace: env.SARVAM_TTS_PACE
    }),
    signal: AbortSignal.timeout(SARVAM_TIMEOUT_MS)
  });

  if (!response.ok) {
    throw await sarvamRequestError(response, "Sarvam speech synthesis failed");
  }

  const payload = (await response.json()) as SarvamTtsResponse;
  const audioBase64 = payload.audios?.join("") ?? "";
  if (!audioBase64) {
    throw AppError.serviceUnavailable("Sarvam did not return synthesized audio");
  }

  return {
    audioBase64,
    mimeType: mimeTypeForCodec(env.SARVAM_TTS_CODEC),
    ...(payload.request_id ? { requestId: payload.request_id } : {})
  };
}

function ensureSarvamConfigured(): void {
  if (!env.SARVAM_API_KEY.trim()) {
    throw AppError.serviceUnavailable("Sarvam is not configured");
  }
}

async function sarvamRequestError(response: Response, fallback: string): Promise<AppError> {
  await response.body?.cancel();
  return AppError.serviceUnavailable(fallback, {
    reason: "SPEECH_PROVIDER_HTTP_ERROR",
    upstreamStatus: response.status
  });
}

function sarvamBaseUrl(): string {
  return env.SARVAM_API_BASE_URL.replace(/\/$/, "");
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes("wav")) return "wav";
  if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("webm")) return "webm";
  return "m4a";
}

function mimeTypeForCodec(codec: string): string {
  if (codec === "mp3") return "audio/mpeg";
  if (codec === "opus") return "audio/ogg";
  return "audio/wav";
}

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const arrayBuffer = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(arrayBuffer).set(buffer);
  return arrayBuffer;
}

function getUrlHost(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).host;
  } catch {
    return "";
  }
}
