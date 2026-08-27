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

export function inferResponseLanguage(content: string, history: PromptHistoryMessage[]): string {
  const latestExplicit = explicitLanguagePreference(content);
  if (latestExplicit) return latestExplicit;
  if (containsTamil(content)) return "Tamil script. Reply in natural Tamil, not Hindi/Hinglish/English.";
  if (containsDevanagari(content)) return "Hindi in Devanagari script unless the user requested Hinglish.";
  if (looksLikeRomanHinglish(content)) {
    return "Roman Hinglish. Use Hindi/English mix written only with Latin letters. Do not use Devanagari.";
  }

  const previousPreference = [...history]
    .reverse()
    .filter((message) => message.role === "user")
    .map((message) => explicitLanguagePreference(message.content))
    .find((language): language is string => Boolean(language));

  return previousPreference ?? "Match the latest user's language and script.";
}

export function classifyLatestTurn(content: string): LatestTurnIntent {
  if (explicitLanguagePreference(content)) return "language_switch";
  if (isLowMood(content)) return "low_mood";
  if (isCriticism(content)) return "criticism";
  if (isAffection(content)) return "affection";
  return "default";
}

function explicitLanguagePreference(text: string): string | null {
  const lower = normalizeForIntent(text);
  if (/\b(hinglish|hindi english|hindi-english|roman hindi|hindi in english)\b/.test(lower)) {
    return "Roman Hinglish. Use Hindi/English mix written only with Latin letters. Do not use Devanagari.";
  }
  if (/\b(no|not|dont|don't|stop)\s+(talking\s+|speaking\s+|replying\s+|use\s+|using\s+|in\s+)?hindi\b/.test(lower)) {
    return "English, unless the user asks for another language.";
  }
  if (/\b(no|not|dont|don't|stop)\s+(talking\s+|speaking\s+|replying\s+|use\s+|using\s+|in\s+)?english\b/.test(lower)) {
    return "Match the latest non-English language the user is using.";
  }
  if (/\b(tamil|tamizh)\b/.test(lower)) {
    return "Tamil script. Reply in natural Tamil, not Hindi/Hinglish/English.";
  }
  if (/\b(hindi)\b/.test(lower)) {
    return "Hindi. If the user wrote in Latin letters, use Roman Hinglish; otherwise use Devanagari.";
  }
  if (/\b(english)\b/.test(lower)) {
    return "English.";
  }
  return null;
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
  return /\b(i\s*(love|lobe|luv)\s*(you|u)|love\s*(you|u)|miss\s*(you|u|ypu)|pyar|pyaar)\b/.test(
    lower
  );
}

function looksLikeRomanHinglish(text: string): boolean {
  const lower = normalizeForIntent(text);
  const markers =
    lower.match(
      /\b(aaj|acha|accha|achi|acchi|achhi|hai|hain|ho|hoon|hu|mera|meri|mere|mujhe|tum|tumhara|tumhari|kya|kyu|kyun|nahi|nahin|nhi|baat|saath|dil|bekar|lagta|lagti|kar|raha|rahi|toh)\b/g
    ) ?? [];
  return markers.length >= 2;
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
