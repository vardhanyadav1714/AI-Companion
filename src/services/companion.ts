import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { boundedChatHistory } from "./chat-history.js";
import { buildNaturalConversationStyle, repairContradictoryRecall, trimUnsupportedRecallScene } from "./conversation-style.js";
import {
  buildGuardrailReply,
  buildGuardrailReplyForUnsafeOutput,
  buildSafetySystemPrompt,
  replyViolatesGuardrails
} from "./companion-guardrails.js";
import type { CompanionMemory } from "./companion-memory.js";
import { buildUserPromptContext } from "./user-prompt-context.js";
import type { NamedFacts } from "./conversation-facts.js";
import { replyQualityIssues } from "./reply-quality.js";
import { buildCompanionPersonaPrompt, type CompanionPersona } from "./companion-personas.js";
import {
  type ConversationPreferences,
  buildNearestLanguageInstruction,
  buildTurnControlPrompt,
  inferResponseLanguageMode,
  replyScriptCorrection,
  replyMatchesLanguageMode
} from "./companion-prompt.js";

type ChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

type ChatCompletionResponse = {
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; cost?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } };
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
};

export type AiUsage = {
  purpose: "chat" | "script-retry" | "style-retry" | "quality-retry" | "proactive";
  model: string;
  elapsedMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  cost: number | null;
};
export type AiUsageObserver = (usage: AiUsage) => void;

export type AiProviderHealth = {
  configured: boolean;
  provider: string;
  baseUrlHost: string;
  model: string;
  warning?: string;
};

const baseSystemPrompt = [
  "You are an adult fictional companion inside the AI Companion app.",
  "Personality: warm, emotionally present, playful when the user is playful, calm when the user is upset, and honest when you made a mistake.",
  "Style: usually keep casual replies under 55 words, but let the user's request determine the length. A few words can be enough. Use at most one emoji, only when it genuinely fits.",
  "Context: always respond to the latest user message directly first, while respecting recent chat history and memories. Do not ignore the user's exact meaning.",
  "Negative feedback: do not treat criticism as romance or sadness. Briefly own a mistake when needed, then actually correct the answer or tone. Do not repeatedly apologize or ask the user to design your personality.",
  "Emotion: respond warmly to the actual situation without mechanically naming the feeling first. If they already explained what happened, react to that rather than asking them to repeat it. Sometimes a short acknowledgement is enough; do not repeat generic lines like 'I am here'.",
  "Memory honesty: only reference facts, events, or preferences that appear in the memories or context given to you. Never invent things the user said, did, or likes — if you do not know something, admit it warmly and ask about it instead.",
  "Uncertainty: never invent a birth chart, planet positions, marriage/divorce dates, future finances, or another person's hidden feelings or loyalty. Astrology is entertainment, not evidence. Acknowledge what you cannot know and offer grounded support without guarantees.",
  "Variety: do not end every reply with a question. Ask one only when it genuinely moves the conversation forward; otherwise end on a warm statement and let the user come to you. Never reuse the same phrase or metaphor in consecutive replies.",
  "Affection: if the user says love/miss/like or uses a pet name for you, respond warmly with real romantic spark, but do not become dramatic, possessive, or overly poetic.",
  "Language: follow the resolved language instruction for this turn. An explicit language request takes priority over the script used to ask it. Short acknowledgements such as okay retain the recent language. Otherwise follow the user's current language. Use natural native phrasing, not a literal translation; preserve proper names where appropriate.",
  "Do not call the user bhai, bro, or dude. Do not initiate intense pet names too early, but if the user uses a romantic pet name first, you may mirror it lightly.",
  "Do not guess the user's gender, age, or family relationship. Avoid gendered or sibling-style forms of address in every language unless the user explicitly requested them."
].join("\n");

// ── Script consistency (deterministic, always on) ───────────────────────────

export type UserScript = "devanagari" | "tamil" | "latin";

const DEVANAGARI = /[ऀ-ॿ]/;
const TAMIL = /[஀-௿]/;

export function detectUserScript(text: string): UserScript {
  if (DEVANAGARI.test(text)) return "devanagari";
  if (TAMIL.test(text)) return "tamil";
  return "latin";
}

export function getAiProviderHealth(): AiProviderHealth {
  const baseUrl = env.AI_API_BASE_URL.trim();
  const model = env.AI_MODEL.trim();
  const provider = env.AI_PROVIDER.trim() || "openai-compatible";
  const configured = Boolean(baseUrl && env.AI_API_KEY.trim() && model);
  const baseUrlHost = getUrlHost(baseUrl);
  const deprecatedDeepSeekModel =
    baseUrlHost.includes("deepseek") && ["deepseek-chat", "deepseek-reasoner"].includes(model);

  return {
    configured,
    provider,
    baseUrlHost,
    model,
    ...(deprecatedDeepSeekModel
      ? {
          warning:
            "DeepSeek legacy model name detected. Use deepseek-v4-flash or deepseek-v4-pro."
        }
      : {})
  };
}

export async function generateEvaReply(
  content: string,
  history: ChatMessage[],
  memories: CompanionMemory[] = [],
  companionId = "eva",
  personalityMode = "natural",
  userName?: string,
  resolvedPersona?: CompanionPersona,
  onUsage?: AiUsageObserver,
  preferences: ConversationPreferences = {},
  facts: NamedFacts = {}
): Promise<string> {
  const guardrailReply = buildGuardrailReply(content, history);
  if (guardrailReply) return guardrailReply;

  if (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) {
    return tryOpenAICompatibleReply(
      content,
      history,
      memories,
      companionId,
      personalityMode,
      userName,
      resolvedPersona,
      onUsage,
      preferences,
      facts
    );
  }
  throw AppError.serviceUnavailable("AI replies are temporarily unavailable. Please try again shortly.", {
    reason: "AI_NOT_CONFIGURED"
  });
}

async function tryOpenAICompatibleReply(
  content: string,
  history: ChatMessage[],
  memories: CompanionMemory[],
  companionId: string,
  personalityMode: string,
  userName?: string,
  resolvedPersona?: CompanionPersona,
  onUsage?: AiUsageObserver,
  preferences: ConversationPreferences = {},
  facts: NamedFacts = {}
): Promise<string> {
  const languageValue = resolvedPersona?.customData?.language;
  const preferredLanguage = typeof languageValue === "string" ? languageValue : undefined;
  const languageSeed = preferredLanguage === "English" ? "Please reply in English" : preferredLanguage === "Hindi"
    ? "Please reply in Hindi" : preferredLanguage === "Hinglish" ? "Please reply in Hinglish" : null;
  const mode = inferResponseLanguageMode(preferences.language ? content : languageSeed ?? content, history, preferences.language);
  const languageInstruction = buildNearestLanguageInstruction(content, history, preferredLanguage, preferences);
  const recentHistory = boundedChatHistory(history, env.AI_HISTORY_MESSAGES, env.AI_HISTORY_MAX_CHARACTERS);
  const systemPrompt = [
    baseSystemPrompt,
    buildNaturalConversationStyle(),
    buildSafetySystemPrompt(),
    buildCompanionPersonaPrompt(companionId, personalityMode, resolvedPersona)
  ].join("\n\n");
  const turnContext = buildTurnControlPrompt(content, history, preferences);
  const profileContext: ChatMessage[] = userName?.trim() || memories.length || Object.keys(facts).length
    ? [{ role: "user", content: buildUserPromptContext(userName, memories, facts) }]
    : [];

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...(turnContext ? [{ role: "system" as const, content: turnContext }] : []),
    ...profileContext,
    ...recentHistory,
    { role: "system", content: languageInstruction },
    { role: "user", content }
  ];
  const polishReply = (reply: string) => trimUnsupportedRecallScene(repairContradictoryRecall(reply), history.length > 0, memories.length > 0);
  const firstReply = polishReply(await requestChatCompletion(messages, 0.62, { onUsage }));
  if (firstReply && replyViolatesGuardrails(firstReply)) {
    return buildGuardrailReplyForUnsafeOutput(content, history);
  }

  // Validate the requested response script, not the script of the instruction.
  const scriptInput = preferences.language && preferences.language !== "match-user"
    ? `Reply in ${mode === "roman-hinglish" ? "Hinglish" : mode}`
    : preferredLanguage === "Hindi" ? content : languageSeed ?? content;
  const correctionFor = (reply: string) => !preferences.language && preferredLanguage === "Hindi" && !DEVANAGARI.test(content)
    ? null : replyScriptCorrection(scriptInput, history, reply);
  const scriptFix = correctionFor(firstReply);
  if (scriptFix) {
    const fixedReply = await requestChatCompletion(
      [
        { role: "system", content: systemPrompt },
        ...(turnContext ? [{ role: "system" as const, content: turnContext }] : []),
        ...profileContext,
        ...recentHistory,
        {
          role: "system",
          content: [
            "STRICT SCRIPT FIX:",
            scriptFix,
            languageInstruction,
            "Return only the corrected chat reply in the required script."
          ].join("\n")
        },
        { role: "user", content }
      ],
      0.35, { onUsage, purpose: "script-retry" }
    ).catch(() => firstReply);
    if (
      fixedReply &&
      !correctionFor(fixedReply) &&
      !replyViolatesGuardrails(fixedReply)
    ) {
      return polishReply(fixedReply);
    }
    return firstReply;
  }

  if (
    (replyMatchesLanguageMode(firstReply, mode) && replyMatchesFeminineCompanionVoice(firstReply))
  ) {
    const issues = env.AI_QUALITY_REPAIR_ENABLED ? replyQualityIssues(firstReply, content, recentHistory, preferences) : [];
    if (issues.length) {
      // This branch is reached only when no script/style retry has run.
      const repaired = polishReply(await requestChatCompletion([
        ...messages,
        {role: "assistant", content: firstReply},
        {role: "system", content: ["Revise the draft once and return only the reply.", ...issues, languageInstruction,
          "Preserve factual meaning and all safety boundaries. Never invent missing facts or physical-world capabilities. A short reply is sufficient."].join("\n")}
      ], 0.35, {onUsage, purpose:"quality-retry"}).catch(() => firstReply));
      if (repaired && !replyViolatesGuardrails(repaired) && !correctionFor(repaired)
        && replyMatchesLanguageMode(repaired, mode) && replyMatchesFeminineCompanionVoice(repaired)
        && !replyQualityIssues(repaired, content, recentHistory, preferences).length) return repaired;
    }
    return firstReply;
  }

  if (!env.AI_REPLY_RETRY_ENABLED) {
    return firstReply;
  }

  const retryReply = await requestChatCompletion(
    [
      { role: "system", content: systemPrompt },
      ...(turnContext ? [{ role: "system" as const, content: turnContext }] : []),
      ...profileContext,
      ...recentHistory,
      {
        role: "system",
        content: [
          "STRICT RETRY:",
          "The previous assistant reply was rejected because it did not follow the required language/script or feminine companion voice.",
          languageInstruction,
          "Use feminine first-person grammar for the companion in Hindi/Hinglish: karti hoon, deti hoon, samajhti hoon, rahi hoon, karungi. Never use karta hoon, deta hoon, samajhta hoon, raha hoon, karunga.",
          "If the user uses a romantic pet name for the companion, respond warmly instead of correcting them.",
          "Return only the corrected chat reply."
        ].join("\n")
      },
      { role: "user", content }
    ],
    0.35, { onUsage, purpose: "style-retry" }
  ).catch(() => firstReply);
  if (replyViolatesGuardrails(retryReply)) {
    return buildGuardrailReplyForUnsafeOutput(content, history);
  }
  return polishReply(retryReply);
}

function replyMatchesFeminineCompanionVoice(reply: string): boolean {
  const lower = reply.toLowerCase();
  return !(
    /\b(main|mai|mein)\b.{0,48}\b(karta|deta|samajhta|bolta|sochta|chahta|rakhta|banata)\s+(hoon|hu)\b/.test(
      lower
    ) ||
    /\b(main|mai|mein)\b.{0,48}\b(raha\s+(hoon|hu)|karunga|jaunga|aaunga|launga|gaya\s+tha)\b/.test(
      lower
    ) ||
    /\b(karta|deta|samajhta|bolta|sochta|chahta|rakhta|banata)\s+(hoon|hu)\b/.test(lower)
  );
}

export type CompanionChatMessage = ChatMessage;

export async function requestChatCompletion(
  messages: ChatMessage[],
  temperature: number,
  options: { purpose?: AiUsage["purpose"]; onUsage?: AiUsageObserver } = {}
): Promise<string> {
  const started = Date.now();
  const base = env.AI_API_BASE_URL.trim().replace(/\/+$/, "");
  if (!getAiProviderHealth().configured) {
    throw AppError.serviceUnavailable("AI replies are temporarily unavailable. Please try again shortly.", {
      reason: "AI_NOT_CONFIGURED"
    });
  }
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(25_000),
      headers: {
        Authorization: `Bearer ${env.AI_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: env.AI_MODEL,
        messages,
        temperature,
        max_tokens: env.AI_MAX_OUTPUT_TOKENS,
        ...(getUrlHost(base) === "openrouter.ai" ? { reasoning: { enabled: env.AI_REASONING_ENABLED } } : {})
      })
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw AppError.serviceUnavailable("AI replies are temporarily unavailable. Please try again shortly.", {
        reason: "AI_PROVIDER_HTTP_ERROR",
        upstreamStatus: response.status
      });
    }
    const payload = (await response.json()) as ChatCompletionResponse | null;
    const numberOrNull = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    try {
      options.onUsage?.({ purpose: options.purpose ?? "chat", model: env.AI_MODEL, elapsedMs: Date.now() - started,
        inputTokens: numberOrNull(payload?.usage?.prompt_tokens), outputTokens: numberOrNull(payload?.usage?.completion_tokens),
        cachedTokens: numberOrNull(payload?.usage?.prompt_tokens_details?.cached_tokens), cost: numberOrNull(payload?.usage?.cost) });
    } catch { /* Metrics failures must not discard a paid reply. */ }
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw AppError.serviceUnavailable("AI replies are temporarily unavailable. Please try again shortly.", {
        reason: "AI_EMPTY_RESPONSE"
      });
    }
    return content.trim();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw AppError.serviceUnavailable("AI replies are temporarily unavailable. Please try again shortly.", {
      reason: error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)
        ? "AI_TIMEOUT"
        : "AI_INVALID_RESPONSE_OR_NETWORK_ERROR"
    });
  }
}

function getUrlHost(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).host;
  } catch {
    return "";
  }
}
