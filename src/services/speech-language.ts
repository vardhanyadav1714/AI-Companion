import { inferResponseLanguageMode, type ResponseLanguageMode } from "./companion-prompt.js";

/** Select English/Hindi per reply; retain the configured voice for other scripts. */
export function sarvamReplyLanguage(
  text: string, languageMode: ResponseLanguageMode | undefined, configuredLanguage: string
): string {
  if (/\p{Script=Devanagari}/u.test(text)) return configuredLanguage === "mr-IN" ? "mr-IN" : "hi-IN";
  // Do not reinterpret a regional-language script as English.
  if (/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text)) return configuredLanguage;
  if (languageMode === "roman-hinglish" || languageMode === "hindi") return "hi-IN";
  if (languageMode === "english") return "en-IN";
  return inferResponseLanguageMode(text, []) === "roman-hinglish" ? "hi-IN" : "en-IN";
}

export function sarvamReplySpeaker(language: string, configuredLanguage: string, configuredSpeaker: string): string {
  if (language === configuredLanguage) return configuredSpeaker;
  if (language === "en-IN") return "ishita";
  if (language === "hi-IN") return "priya";
  return configuredSpeaker;
}
