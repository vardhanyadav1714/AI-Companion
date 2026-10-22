import { env } from "../config/index.js";

// Bulbul speaker IDs are model-specific. Keep identities stable across turns.
const bulbulV3Voices: Readonly<Record<string, string>> = Object.freeze({
  eva: "priya",
  aria: "shreya",
  nova: "ishita",
  riya: "simran",
  mira: "neha",
  sera: "pooja"
});

export function companionSarvamVoice(companionId?: string): string {
  if (env.SARVAM_TTS_MODEL !== "bulbul:v3") return env.SARVAM_TTS_SPEAKER;
  // Custom companions use the configured default, never a user-provided speaker.
  return companionId && Object.hasOwn(bulbulV3Voices, companionId)
    ? bulbulV3Voices[companionId]!
    : env.SARVAM_TTS_SPEAKER;
}
