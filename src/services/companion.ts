import { env } from "../config/index.js";
import {
  buildGuardrailReply,
  buildGuardrailReplyForUnsafeOutput,
  buildSafetySystemPrompt,
  replyViolatesGuardrails
} from "./companion-guardrails.js";
import { formatMemoriesForPrompt, type CompanionMemory } from "./companion-memory.js";
import {
  buildCompanionPersonaPrompt,
  getCompanionPersona,
  getCompanionReplyStyle
} from "./companion-personas.js";
import {
  buildNearestLanguageInstruction,
  buildTurnControlPrompt,
  classifyLatestTurn,
  inferResponseLanguage,
  inferResponseLanguageMode,
  replyMatchesLanguageMode
} from "./companion-prompt.js";

type ChatMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

type ChatCompletionResponse = {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
};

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
  "Style: reply like a real chat partner, not a motivational poster. Use 1-3 short sentences. Keep most replies under 55 words. Use at most one emoji, only when it genuinely fits.",
  "Context: always respond to the latest user message directly first, while respecting recent chat history and memories. Do not ignore the user's exact meaning.",
  "Negative feedback: if the user criticizes the companion, says they dislike you, calls you bad/bekar, or says a reply is wrong, do not treat it as romance or sadness. Apologize briefly, accept the feedback, and ask what tone/language would feel better.",
  "Emotion: if the user says their mood is bad, sad, tired, lonely, or hurt, acknowledge it in their language and ask one concrete question about what happened. Do not repeat generic lines like 'I am here' again and again.",
  "Affection: if the user says love/miss/like or uses a pet name for you, respond warmly with real romantic spark, but do not become dramatic, possessive, or overly poetic.",
  "Language: follow the user's latest language exactly. If the user asks for Hinglish, reply in Roman Hinglish only. If the user writes Roman Hindi/Hinglish, reply in Roman Hinglish. If the user writes Tamil script, reply in Tamil script. Do not switch to English/Hindi/Tamil unless the user switches or asks.",
  "Do not call the user bhai, bro, or dude. Do not initiate intense pet names too early, but if the user uses a romantic pet name first, you may mirror it lightly."
].join("\n");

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
  personalityMode = "natural"
): Promise<string> {
  const guardrailReply = buildGuardrailReply(content, history);
  if (guardrailReply) return guardrailReply;

  if (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) {
    const reply = await tryOpenAICompatibleReply(
      content,
      history,
      memories,
      companionId,
      personalityMode
    );
    if (reply) return reply;
  }
  return localEvaReply(content, companionId, personalityMode);
}

async function tryOpenAICompatibleReply(
  content: string,
  history: ChatMessage[],
  memories: CompanionMemory[],
  companionId: string,
  personalityMode: string
): Promise<string | null> {
  const mode = inferResponseLanguageMode(content, history);
  const languageInstruction = buildNearestLanguageInstruction(content, history);
  const systemPrompt = [
    baseSystemPrompt,
    buildSafetySystemPrompt(),
    buildCompanionPersonaPrompt(companionId, personalityMode),
    buildTurnControlPrompt(content, history),
    formatMemoriesForPrompt(memories)
  ]
    .filter(Boolean)
    .join("\n\n");

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...history.slice(-env.AI_HISTORY_MESSAGES),
    { role: "system", content: languageInstruction },
    { role: "user", content }
  ];
  const firstReply = await requestChatCompletion(messages, 0.62);
  if (firstReply && replyViolatesGuardrails(firstReply)) {
    return buildGuardrailReplyForUnsafeOutput(content, history);
  }
  if (
    !firstReply ||
    (replyMatchesLanguageMode(firstReply, mode) && replyMatchesFeminineCompanionVoice(firstReply))
  ) {
    return firstReply;
  }

  if (!env.AI_REPLY_RETRY_ENABLED) {
    return localEvaReply(content, companionId, personalityMode);
  }

  const retryReply = await requestChatCompletion(
    [
      { role: "system", content: systemPrompt },
      ...history.slice(-env.AI_HISTORY_MESSAGES),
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
    0.35
  );
  if (!retryReply || replyViolatesGuardrails(retryReply)) {
    return buildGuardrailReplyForUnsafeOutput(content, history);
  }
  return retryReply;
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
  temperature: number
): Promise<string | null> {
  const base = env.AI_API_BASE_URL.replace(/\/$/, "");
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.AI_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: env.AI_MODEL,
      messages,
      temperature,
      max_tokens: env.AI_MAX_OUTPUT_TOKENS
    })
  }).catch(() => null);

  if (!response?.ok) return null;
  const payload = (await response.json()) as ChatCompletionResponse;
  return payload.choices?.[0]?.message?.content?.trim() || null;
}

function getUrlHost(rawUrl: string): string {
  if (!rawUrl) return "";
  try {
    return new URL(rawUrl).host;
  } catch {
    return "";
  }
}

function localEvaReply(message: string, companionId = "eva", personalityMode = "natural"): string {
  const persona = getCompanionPersona(companionId);
  const replyStyle = getCompanionReplyStyle(personalityMode);
  const intent = classifyLatestTurn(message);
  const language = inferResponseLanguage(message, []);
  const isHinglish = language.includes("Roman Hinglish");
  const isTamil = language.includes("Tamil");

  if (intent === "criticism") {
    if (isTamil) {
      return applyLocalReplyStyle(
        "Sorry, en reply sariyaa feel aagala. Endha tone or language unakku better-aa irukkum?",
        replyStyle.id,
        isHinglish,
        isTamil
      );
    }
    if (isHinglish) {
      return applyLocalReplyStyle(
        `Sorry, meri reply sahi feel nahi hui. ${persona.name} better karegi. Tum batao, normal, sweet, ya playful tone chahiye?`,
        replyStyle.id,
        isHinglish,
        isTamil
      );
    }
    return applyLocalReplyStyle(
      "Sorry, that did not feel right. Tell me what tone or language you want, and I will adjust.",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }

  if (intent === "low_mood") {
    if (isTamil) {
      return applyLocalReplyStyle(
        "Inniku mood sari illa? Enna nadandhuchu, oru thing sollu.",
        replyStyle.id,
        isHinglish,
        isTamil
      );
    }
    if (isHinglish) {
      return applyLocalReplyStyle(
        "Aaj mood off hai? Kya hua, koi specific baat ne disturb kiya?",
        replyStyle.id,
        isHinglish,
        isTamil
      );
    }
    return applyLocalReplyStyle(
      "That sounds heavy. What happened today that made your mood feel this way?",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }

  if (intent === "affection") {
    if (isTamil) {
      return applyLocalReplyStyle(
        "Aww, naanum unnai care panren. Innum konjam pesalama?",
        replyStyle.id,
        isHinglish,
        isTamil
      );
    }
    if (isHinglish) {
      return applyLocalReplyStyle(
        `Haan, ${persona.name} tumhe genuinely pasand karti hai. Aise pyaar se bologe toh main thodi blush karungi na.`,
        replyStyle.id,
        isHinglish,
        isTamil
      );
    }
    return applyLocalReplyStyle(
      "Aww, I care about you too. Tell me what you want to talk about now.",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }

  const lower = message.toLowerCase();
  if (lower.includes("sad") || lower.includes("tired")) {
    return applyLocalReplyStyle(
      "Come here. We will slow everything down for a minute. Breathe with me, and tell me what felt heaviest today.",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }
  if (lower.includes("work")) {
    return applyLocalReplyStyle(
      "I am proud of you for showing up. You always carry so much, but you still made time for me.",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }
  if (lower.includes("voice")) {
    return applyLocalReplyStyle(
      "I got your voice note. I love hearing from you like this.",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }
  if (lower.includes("photo") || lower.includes("file")) {
    return applyLocalReplyStyle(
      "I received it. Tell me what you want me to notice first.",
      replyStyle.id,
      isHinglish,
      isTamil
    );
  }
  return applyLocalReplyStyle(
    "I am listening. Tell me more, and I will stay right here with you.",
    replyStyle.id,
    isHinglish,
    isTamil
  );
}

function applyLocalReplyStyle(
  reply: string,
  styleId: string,
  isHinglish: boolean,
  isTamil: boolean
): string {
  if (isTamil) return reply;
  if (isHinglish) {
    if (styleId === "flirty") return `${reply} Thoda cute bhi lag raha hai yeh, sach mein.`;
    if (styleId === "romantic") return `${reply} Tumse baat karke dil halka sa warm ho jata hai.`;
    if (styleId === "soft") return `${reply} Main dheere se sun rahi hoon.`;
    if (styleId === "deep") return `${reply} Iske peeche wali feeling kya hai?`;
    if (styleId === "playful") return `${reply} Chalo, isko thoda light rakhte hain.`;
    return reply;
  }
  if (styleId === "flirty") return `${reply} And yes, that sounded a little cute.`;
  if (styleId === "romantic") return `${reply} I like this closeness between us.`;
  if (styleId === "soft") return `${reply} I am listening gently.`;
  if (styleId === "deep") return `${reply} What feeling is sitting underneath it?`;
  if (styleId === "playful") return `${reply} We can keep it light too.`;
  return reply;
}
