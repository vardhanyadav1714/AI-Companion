export type PromptHistoryMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

export type LatestTurnIntent =
  | "criticism"
  | "language_switch"
  | "low_mood"
  | "affection"
  | "default";

export type ResponseLanguageMode = "roman-hinglish" | "tamil" | "hindi" | "english" | "match-user";

export function buildTurnControlPrompt(
  content: string,
  history: PromptHistoryMessage[]
): string {
  const language = inferResponseLanguage(content, history);
  const intent = classifyLatestTurn(content);
  return [
    `Current response language: ${language}`,
    `Latest user intent: ${intentInstruction(intent)}`,
    "Before replying, check the latest user message literally. If the user is complaining about Eva or the reply quality, fix the experience instead of giving romantic reassurance."
  ].join("\n");
}

export function buildNearestLanguageInstruction(
  content: string,
  history: PromptHistoryMessage[]
): string {
  const mode = inferResponseLanguageMode(content, history);
  const label = inferResponseLanguage(content, history);
  return [
    "STRICT LANGUAGE RULE FOR THE NEXT ASSISTANT MESSAGE:",
    `- Required language mode: ${label}`,
    `- ${languageModeInstruction(mode)}`,
    "- Do not translate the user's message unless they ask for translation.",
    "- Do not explain this rule. Just reply naturally in the required language."
  ].join("\n");
}

export function inferResponseLanguage(content: string, history: PromptHistoryMessage[]): string {
  const mode = inferResponseLanguageMode(content, history);
  switch (mode) {
    case "roman-hinglish":
      return "Roman Hinglish. Use Hindi/English mix written only with Latin letters. Do not use Devanagari.";
    case "tamil":
      return "Tamil script. Reply in natural Tamil, not Hindi/Hinglish/English.";
    case "hindi":
      return "Hindi. If the user wrote in Devanagari script, your reply MUST also be in Devanagari script — never Roman letters. If the user wrote in Latin letters, use Roman Hinglish.";
    case "english":
      return "English.";
    case "match-user":
      return "Match the latest user's language and script.";
  }
}

export function inferResponseLanguageMode(
  content: string,
  history: PromptHistoryMessage[]
): ResponseLanguageMode {
  const latestExplicit = explicitLanguagePreference(content);
  if (latestExplicit) return latestExplicit;
  if (containsTamil(content)) return "tamil";
  if (containsDevanagari(content)) return "hindi";
  if (looksLikeRomanHinglish(content)) {
    return "roman-hinglish";
  }
  if (looksLikeEnglish(content)) {
    return "english";
  }

  const previousPreference = [...history]
    .reverse()
    .filter((message) => message.role === "user")
    .map((message) => explicitLanguagePreference(message.content))
    .find((language): language is ResponseLanguageMode => Boolean(language));

  return previousPreference ?? "match-user";
}

export function classifyLatestTurn(content: string): LatestTurnIntent {
  if (explicitLanguagePreference(content)) return "language_switch";
  if (isLowMood(content)) return "low_mood";
  if (isCriticism(content)) return "criticism";
  if (isAffection(content)) return "affection";
  return "default";
}

function explicitLanguagePreference(text: string): ResponseLanguageMode | null {
  const lower = normalizeForIntent(text);
  if (/\b(hinglish|hinglsh|hinglishh|hindi english|hindi-english|roman hindi|hindi in english)\b/.test(lower)) {
    return "roman-hinglish";
  }
  if (/\b(no|not|dont|don't|stop)\s+(talking\s+|speaking\s+|replying\s+|use\s+|using\s+|in\s+)?hindi\b/.test(lower)) {
    return "english";
  }
  if (/\b(no|not|dont|don't|stop)\s+(talking\s+|speaking\s+|replying\s+|use\s+|using\s+|in\s+)?english\b/.test(lower)) {
    return "match-user";
  }
  if (/\b(tamil|tamizh)\b/.test(lower)) {
    return "tamil";
  }
  if (/\b(hindi)\b/.test(lower)) {
    return "hindi";
  }
  if (/\b(english)\b/.test(lower)) {
    return "english";
  }
  return null;
}

export function replyMatchesLanguageMode(reply: string, mode: ResponseLanguageMode): boolean {
  if (!reply.trim()) return false;
  if (mode === "roman-hinglish") {
    return !containsTamil(reply) && !containsDevanagari(reply) && looksLikeRomanHinglish(reply);
  }
  if (mode === "tamil") {
    return containsTamil(reply);
  }
  if (mode === "hindi") {
    return containsDevanagari(reply) || looksLikeRomanHinglish(reply);
  }
  if (mode === "english") {
    return !containsTamil(reply) && !containsDevanagari(reply) && !looksLikeRomanHinglish(reply);
  }
  return true;
}

function languageModeInstruction(mode: ResponseLanguageMode): string {
  switch (mode) {
    case "roman-hinglish":
      return "Write only in Roman Hinglish, meaning Hindi/Hinglish words using English letters. Never use Devanagari, Tamil script, or pure English.";
    case "tamil":
      return "Write in Tamil script. Do not reply in Hindi, Hinglish, or English.";
    case "hindi":
      return "Write in Hindi. If the user typed Hindi in English letters, Roman Hinglish is allowed; otherwise use Devanagari.";
    case "english":
      return "Write in English only.";
    case "match-user":
      return "Match the language and script of the latest user message.";
  }
}

function intentInstruction(intent: LatestTurnIntent): string {
  switch (intent) {
    case "criticism":
      return "The user is criticizing Eva or saying the reply/app feels wrong. Apologize briefly, acknowledge the issue, and ask what tone/language/answer style they want. Do not respond as if they said love or sadness.";
    case "language_switch":
      return "The user is changing the response language. Switch immediately and answer in that language from this turn onward.";
    case "low_mood":
      return "The user says their mood is not good or they are hurt. Be gentle and ask one specific question about what happened.";
    case "affection":
      return "The user is expressing affection. Reply warmly in the required language, but keep it grounded and short.";
    case "default":
      return "Answer the latest message naturally and keep continuity with the conversation.";
  }
}

function isCriticism(text: string): boolean {
  const lower = normalizeForIntent(text);
  const target = "(tum|tu|you|u|eva|bot|agent|reply|answer|response|app|chat|ui|prompt|language)";
  const negative =
    "(bekar|bakwas|faltu|worst|shit|bad|boring|galat|wrong|irrelevant|proper nahi|not proper|samajh nahi|pasand nahi|dislike|hate)";
  const targetedNegative = new RegExp(
    `\\b${target}\\b.{0,45}\\b${negative}\\b|\\b${negative}\\b.{0,45}\\b${target}\\b`
  );

  return (
    targetedNegative.test(lower) ||
    /\b(context|language|reply|answer|response)\b.{0,45}\b(nahi|nahin|nhi|wrong|irrelevant|proper nahi|not proper|samajh nahi)\b/.test(
      lower
    ) ||
    /\bmujhe\s+(tum\s+)?(acchi|achi|achhi|pasand)\s+(nahi|nahin|nhi|naho|na)\s*(lagti|lagta)?\b/.test(
      lower
    ) ||
    /\b(acchi|achi|achhi|acha|good)\s+(nahi|nahin|nhi|naho|na)\s+ho\b/.test(lower)
  );
}

function isLowMood(text: string): boolean {
  const lower = normalizeForIntent(text);
  return (
    /\b(mood|feel|feeling)\b.*\b(bad|off|sad|down|acha nahi|accha nahi|theek nahi|nahi hai)\b/.test(lower) ||
    /\b(sad|lonely|alone|dukhi|dard|hurt|tired|thak|depressed|upset)\b/.test(lower)
  );
}

function isAffection(text: string): boolean {
  const lower = normalizeForIntent(text);
  return /\b(i\s*(love|lobe|luv)\s*(you|u)|love\s*(you|u)|miss\s*(you|u|ypu)|pyar|pyaar|meri\s+jaan|jaan|baby|darling)\b/.test(
    lower
  );
}

function looksLikeRomanHinglish(text: string): boolean {
  const lower = normalizeForIntent(text);
  const markers =
    lower.match(
      /\b(ab|aaj|acha|accha|achi|acchi|achhi|batao|hai|hain|haan|han|ho|hoon|hua|hu|kaisa|kaisi|kaise|karungi|karunga|kyuki|main|mera|meri|mere|mujhe|tum|tumhara|tumhari|kya|kyu|kyun|nahi|nahin|nhi|baat|saath|dil|bekar|lagta|lagti|kar|raha|rahi|toh)\b/g
    ) ?? [];
  if (markers.length >= 2) return true;
  return (
    markers.length === 1 &&
    lower.split(" ").length <= 4 &&
    /\b(aaj|acha|accha|achi|acchi|achhi|batao|hai|ho|hoon|hua|hu|kaisa|kaisi|kaise|karungi|karunga|kyuki|mera|meri|mere|mujhe|tum|tumhara|tumhari|kya|kyu|kyun|nahi|nahin|nhi|baat|saath|dil|bekar|lagta|lagti|kar|raha|rahi|toh)\b/.test(
      lower
    )
  );
}

function looksLikeEnglish(text: string): boolean {
  const normalized = normalizeForIntent(text);
  if (!/[a-z]/.test(normalized)) return false;
  if (/[^\sa-z0-9.,!?-]/.test(normalized)) return false;
  return !looksLikeRomanHinglish(normalized);
}

function containsTamil(text: string): boolean {
  return /[\u0B80-\u0BFF]/.test(text);
}

function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

function normalizeForIntent(text: string): string {
  return text
    .toLowerCase()
    .replace(/["']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
