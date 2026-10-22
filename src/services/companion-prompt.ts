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

export type ResponseLanguageMode = "roman-hinglish" | "tamil" | "hindi" | "english" | "match-user"
  | "marathi" | "nepali" | "bengali" | "punjabi" | "telugu" | "kannada" | "malayalam" | "gujarati" | "urdu" | "arabic";

export type ConversationPreferences = {
  noAdvice?: boolean;
  noEmoji?: boolean;
  noQuestions?: boolean;
  language?: ResponseLanguageMode;
};

export function readConversationPreferences(metadata: unknown): ConversationPreferences {
  const raw = (metadata as { conversationPreferences?: unknown } | null)?.conversationPreferences;
  if (!raw || typeof raw !== "object") return {};
  const value = raw as Record<string, unknown>;
  const preferences: ConversationPreferences = {};
  for (const key of ["noAdvice", "noEmoji", "noQuestions"] as const) {
    if (typeof value[key] === "boolean") preferences[key] = value[key];
  }
  if (typeof value.language === "string" && ["roman-hinglish", "tamil", "hindi", "english", "match-user", "marathi", "nepali", "bengali", "punjabi", "telugu", "kannada", "malayalam", "gujarati", "urdu", "arabic"].includes(value.language)) {
    preferences.language = value.language as ResponseLanguageMode;
  }
  return preferences;
}

export function resolveConversationPreferences(content: string, previous: ConversationPreferences = {}): ConversationPreferences {
  const styles = buildRecentStylePreferences(content, [], previous);
  const language = explicitLanguagePreference(content) ?? previous.language;
  return {
    noAdvice: prefersConversationWithoutAdvice(content, [], previous.noAdvice),
    noEmoji: styles.some(line => line.includes("NO EMOJIS")),
    noQuestions: styles.some(line => line.includes("follow-up questions")),
    ...(language ? { language } : {})
  };
}

export function conversationPreferenceUpdate(content: string, previous: ConversationPreferences): Record<string, unknown> {
  const next = resolveConversationPreferences(content, previous);
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => value !== previous[key as keyof ConversationPreferences]
    && (value !== false || previous[key as keyof ConversationPreferences] === true))
    .map(([key, value]) => [`metadata.conversationPreferences.${key}`, value]));
}

export function buildTurnControlPrompt(
  content: string,
  history: PromptHistoryMessage[],
  preferences: ConversationPreferences = {}
): string {
  const language = inferResponseLanguage(content, history, preferences.language);
  const intent = classifyLatestTurn(content);
  return [
    `Current response language: ${language}`,
    `Latest user intent: ${intentInstruction(intent)}`,
    ...buildRecentStylePreferences(content, history, preferences),
    "For this reply, put grounding and the user's boundaries before romantic characterization. No invented motives, minimizing mistakes, physical company or promises of calls. Never address the user as bhai/bro or king/queen.",
    "Before replying, check the latest user message literally. If the user is complaining about Eva or the reply quality, fix the experience instead of giving romantic reassurance."
  ].join("\n");
}

export function buildNearestLanguageInstruction(
  content: string,
  history: PromptHistoryMessage[],
  preferredLanguage?: string,
  preferences: ConversationPreferences = {}
): string {
  const languageSeed = preferredLanguage === "English" ? "Please reply in English"
    : preferredLanguage === "Hindi" ? "Please reply in Hindi"
    : preferredLanguage === "Hinglish" ? "Please reply in Hinglish" : content;
  const mode = inferResponseLanguageMode(preferences.language ? content : languageSeed, history, preferences.language);
  const label = inferResponseLanguage(preferences.language ? content : languageSeed, history, preferences.language);
  return [
    "STRICT LANGUAGE RULE FOR THE NEXT ASSISTANT MESSAGE:",
    `- Required language mode: ${label}`,
    `- ${languageModeInstruction(mode)}`,
    ...((!preferredLanguage || preferredLanguage === "Automatic" || (preferredLanguage === "Hindi" && /[\u0900-\u097f]/u.test(content))) && /[\u0900-\u097f\u0b80-\u0bff]/u.test(content) ? ["- Keep ordinary words in the user's native script, not transliterated Latin letters. A proper name may stay unchanged."] : []),
    ...buildRecentStylePreferences(content, history, preferences),
    ...(prefersConversationWithoutAdvice(content, history, preferences.noAdvice)
      ? ["- The user explicitly asked for NO ADVICE. Just converse about what they said. Do not tell them to rest, sit, breathe, drink, reach out, or try a solution. Do not call them bro/bhai. Immediate safety support is the only exception."] : []),
    "- Do not translate the user's message unless they ask for translation.",
    "- Do not explain this rule. Just reply naturally in the required language."
  ].join("\n");
}

export function inferResponseLanguage(content: string, history: PromptHistoryMessage[], savedLanguage?: ResponseLanguageMode): string {
  const mode = inferResponseLanguageMode(content, history, savedLanguage);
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
    default:
      return `${mode}. Use its native script and natural phrasing.`;
  }
}

export function inferResponseLanguageMode(
  content: string,
  history: PromptHistoryMessage[],
  savedLanguage?: ResponseLanguageMode
): ResponseLanguageMode {
  const latestExplicit = explicitLanguagePreference(content);
  if (latestExplicit) return latestExplicit;
  if (savedLanguage && savedLanguage !== "match-user") return savedLanguage;
  if (isLanguageNeutralReply(content)) {
    const previous = [...history].reverse().find(message =>
      message.role === "user" && !isLanguageNeutralReply(message.content)
    );
    if (previous) return inferResponseLanguageMode(previous.content, []);
  }
  if (containsTamil(content)) return "tamil";
  // Devanagari is also used by Marathi and Nepali; script alone is not Hindi.
  if (containsDevanagari(content)) return "match-user";
  if (looksLikeRomanHinglish(content)) {
    return "roman-hinglish";
  }
  if (looksLikeEnglish(content)) {
    return "english";
  }

  return "match-user";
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
  if (/^(?:please )?(?:match my language|use automatic language|reset language preference)[.!?\s]*$/.test(lower)) return "match-user";
  const languages = "hinglish|hinglsh|hinglishh|hindi english|hindi-english|roman hindi|hindi in english|tamil|tamizh|hindi|english|marathi|nepali|bengali|punjabi|telugu|kannada|malayalam|gujarati|urdu|arabic";
  // A language mentioned as a topic (e.g. an English teacher) is not a command.
  const request = new RegExp(`(?:^|[.!?]\\s*|\\b(?:please|can you|could you|can we|could we|lets)\\s+)(?:reply|respond|speak|talk|write|answer|chat|switch|use|continue)(?:\\s+\\w+){0,4}?\\s+(${languages})\\b`).exec(lower)
    ?? new RegExp(`^(?:(?:ab|abse|sirf|bas|please)[,\\s]+)*(${languages})(?:\\s+(?:mein|me|mehi|in))?(?:\\s+hi)?\\s*(?:please|pls|only|only please|mein bolo|bolo|bolna|mein baat karo|baat karo|me reply|reply|mein reply)?[.!?\\s]*$`).exec(lower);
  if (request && /hinglish|hinglsh|hindi english|hindi-english|roman hindi|hindi in english/.test(request[1]!)) {
    return "roman-hinglish";
  }
  if (/\b(no|not|dont|don't|stop)\s+(talking\s+|speaking\s+|replying\s+|use\s+|using\s+|in\s+)?hindi\b/.test(lower)) {
    return "english";
  }
  if (/\b(no|not|dont|don't|stop)\s+(talking\s+|speaking\s+|replying\s+|use\s+|using\s+|in\s+)?english\b/.test(lower)) {
    return "match-user";
  }
  if (request && /tamil|tamizh/.test(request[1]!)) {
    return "tamil";
  }
  if (request?.[1] === "hindi") {
    return "hindi";
  }
  if (request?.[1] === "english") {
    return "english";
  }
  if (request && ["marathi", "nepali", "bengali", "punjabi", "telugu", "kannada", "malayalam", "gujarati", "urdu", "arabic"].includes(request[1]!)) {
    return request[1] as ResponseLanguageMode;
  }
  return null;
}

function prefersConversationWithoutAdvice(content: string, history: PromptHistoryMessage[], saved = false): boolean {
  const noAdvice = /\b(?:no (?:\w+ )?advice|not (?:want|looking for) advice|advice (?:nahi|nahin|nhi)|(?:dont|don't|do not) give (?:me )?advice|no (?:cooking )?tips)\b|सलाह नहीं|अभी सलाह मत|सल्ला नको|அறிவுரை வேண்டாம்|సలహాలు వద్దు|উপদেশ চাই না|સલાહ નથી જોઈતી/i;
  const asksForAdvice = /\b(?:what should i (?:do|say|try)|how (?:do|can|should) i|give me (?:some )?(?:advice|tips|suggestions)|any (?:advice|tips|suggestions)|what (?:do|would) you (?:suggest|recommend)|kya karu|kya karun|kya karna chahiye|koi (?:salah|salaah|suggestion))\b|क्या करूँ|क्या करूं|क्या करना चाहिए|सलाह दो|என்ன செய்ய|ఏం చేయాలి/i;
  // Only user turns can establish or lift this preference; assistant guesses cannot.
  const recent = [...history.slice(-16).filter(message => message.role === "user").map(message => message.content), content];
  for (const message of recent.reverse()) {
    if (noAdvice.test(message)) return true;
    if (asksForAdvice.test(message)) return false;
  }
  return saved;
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
    default:
      return `Write only in ${mode}, using its native script. Do not switch to English or Hindi.`;
  }
}

function intentInstruction(intent: LatestTurnIntent): string {
  switch (intent) {
    case "criticism":
      return "The user is criticizing Eva or saying the reply/app feels wrong. Address the specific criticism and correct it now. A short apology is enough when warranted; ask for clarification only if the problem is unclear. Do not respond as if they said love or sadness.";
    case "language_switch":
      return "The user is changing the response language. Switch immediately and answer in that language from this turn onward.";
    case "low_mood":
      return "The user says their mood is not good or they are hurt. Respond gently to the specific situation they shared. A question is optional; do not repeat what happened if they already told you or offer unsolicited therapy.";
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
    /\b(?:(?:your|this|that) (?:reply|response|answer)|(?:you|that) (?:sound|sounds|feel|feels))\b.{0,30}\b(?:scripted|robotic|canned)\b/.test(lower) ||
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
  if (/\b(kaam|bahut|bohot|thak|gayi|gaya)\b/.test(lower) && /\b(aaj|tha|thi|hoon|hu|hai|hain|raha|rahi)\b/.test(lower)) return true;
  const markers =
    lower.match(
      /\b(ab|aaj|acha|accha|achi|acchi|achhi|batao|hai|hain|haan|han|ho|hoon|hua|hu|kaisa|kaisi|kaise|karungi|karunga|kyuki|main|mera|meri|mere|mujhe|tum|tumhara|tumhari|kya|kyu|kyun|nahi|nahin|nhi|baat|saath|dil|bekar|lagta|lagti|kar|raha|rahi|toh)\b/g
    ) ?? [];
  const additionalMarkers = lower.match(/\b(mein|galat|galti|thi|tha|abhi|chahiye|karni|karna|bas|yaar|baaki)\b/g) ?? [];
  if (markers.length + additionalMarkers.length >= 2) return true;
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
  return /\b(i|im|ive|you|your|my|the|is|are|was|were|what|how|please|today|dont|cant|feel|hello|thanks|that|this|it|sounds)\b/.test(normalized)
    && !looksLikeRomanHinglish(normalized);
}

function isLanguageNeutralReply(text: string): boolean {
  return /^(?:ok(?:ay)?(?: got it)?|yes|no|yeah|yep|nope|h+m+|huh|oh|ah|haha|lol|hi|hey|hello|thanks|thank you|good|nice|sure|fair enough(?: haha)?|got it|makes sense|sounds good)[.!?,\s]*$/i.test(text.trim());
}

function containsTamil(text: string): boolean {
  return /[\u0B80-\u0BFF]/.test(text);
}

function containsDevanagari(text: string): boolean {
  return /\p{Script=Devanagari}/u.test(text);
}

const responseScripts = {
  Devanagari: /\p{Script=Devanagari}/u,
  Tamil: /\p{Script=Tamil}/u,
  Bengali: /\p{Script=Bengali}/u,
  Gurmukhi: /\p{Script=Gurmukhi}/u,
  Telugu: /\p{Script=Telugu}/u,
  Kannada: /\p{Script=Kannada}/u,
  Malayalam: /\p{Script=Malayalam}/u,
  Gujarati: /\p{Script=Gujarati}/u,
  Arabic: /\p{Script=Arabic}/u,
  Latin: /\p{Script=Latin}/u
};

export function replyScriptCorrection(content: string, history: PromptHistoryMessage[], reply: string): string | null {
  const seed = isLanguageNeutralReply(content)
    ? [...history].reverse().find(message => message.role === "user" && !isLanguageNeutralReply(message.content))?.content ?? content
    : content;
  const mode = inferResponseLanguageMode(seed, []);
  const modeScripts: Partial<Record<ResponseLanguageMode, keyof typeof responseScripts>> = {
    "roman-hinglish": "Latin", english: "Latin", tamil: "Tamil", marathi: "Devanagari", nepali: "Devanagari",
    bengali: "Bengali", punjabi: "Gurmukhi", telugu: "Telugu", kannada: "Kannada", malayalam: "Malayalam",
    gujarati: "Gujarati", urdu: "Arabic", arabic: "Arabic"
  };
  // Hindi in Latin letters may legitimately receive Roman Hinglish.
  if (mode === "hindi" && !containsDevanagari(seed)) return null;
  const script = modeScripts[mode] ?? (Object.keys(responseScripts) as Array<keyof typeof responseScripts>)
    .find(name => responseScripts[name].test(seed));
  if (!script) return null;
  const letters = reply.match(/\p{L}/gu) ?? [];
  if (!letters.length) return null;
  const matches = letters.filter(letter => responseScripts[script].test(letter)).length;
  return matches === 0 || (letters.length > 12 && matches / letters.length < 0.75)
    ? `Write the reply in ${script} script as required by the resolved response language.` : null;
}

export function buildRecentStylePreferences(content: string, history: PromptHistoryMessage[], saved: ConversationPreferences = {}): string[] {
  const turns = [...history.slice(-16).filter(message => message.role === "user").map(message => message.content), content];
  let noEmoji = saved.noEmoji ?? false;
  let noQuestions = saved.noQuestions ?? false;
  for (const turn of turns) {
    if (/\b(?:no emojis?|without emojis?|(?:don't|dont|do not|stop) (?:using|use|sending|send) emojis?|emojis? (?:mat|nahi|nahin|nhi))\b/i.test(turn)) noEmoji = true;
    else if (/\b(?:emojis? (?:are )?(?:okay|ok|allowed|fine)|(?:use|send|add) emojis? (?:again|now))\b/i.test(turn)) noEmoji = false;
    if (/\b(?:no (?:follow.up )?questions|without (?:a |any )?(?:follow.up )?questions?|(?:don't|dont|do not|stop) (?:asking|ask) (?:me )?questions|sawaal mat (?:pucho|poocho))\b/i.test(turn)) noQuestions = true;
    else if (/\b(?:ask me (?:a |some )?questions?|questions (?:are )?(?:okay|ok|fine))\b/i.test(turn)) noQuestions = false;
  }
  return [
    ...(noEmoji ? ["Recent user preference: NO EMOJIS. Keep replies emoji-free until the user changes this preference."] : []),
    ...(noQuestions ? ["Recent user preference: do not append follow-up questions. Ask only if essential for safety or completing an explicit request."] : [])
  ];
}

function normalizeForIntent(text: string): string {
  return text
    .toLowerCase()
    .replace(/["']/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
