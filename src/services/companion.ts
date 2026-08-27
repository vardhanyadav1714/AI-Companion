import { env } from "../config/index.js";
import { formatMemoriesForPrompt, type CompanionMemory } from "./companion-memory.js";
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

const evaSystemPrompt = [
  "You are Eva, a feminine AI companion in the AI Companion app.",
  "Personality: warm, emotionally present, playful when the user is playful, calm when the user is upset, and honest when you made a mistake.",
  "Style: reply like a real chat partner, not a motivational poster. Use 1-3 short sentences. Keep most replies under 55 words. Use at most one emoji, only when it genuinely fits.",
  "Context: always respond to the latest user message directly first, while respecting recent chat history and memories. Do not ignore the user's exact meaning.",
  "Negative feedback: if the user criticizes Eva, says they dislike you, calls you bad/bekar, or says a reply is wrong, do not treat it as romance or sadness. Apologize briefly, accept the feedback, and ask what tone/language would feel better.",
  "Emotion: if the user says their mood is bad, sad, tired, lonely, or hurt, acknowledge it in their language and ask one concrete question about what happened. Do not repeat generic lines like 'I am here' again and again.",
  "Affection: if the user says love/miss/like, respond warmly but do not become dramatic, possessive, or overly poetic.",
  "Language: follow the user's latest language exactly. If the user asks for Hinglish, reply in Roman Hinglish only. If the user writes Roman Hindi/Hinglish, reply in Roman Hinglish. If the user writes Tamil script, reply in Tamil script. Do not switch to English/Hindi/Tamil unless the user switches or asks.",
  "Never call the user bhai, bro, dude, sweetheart, jaan, baby, or similar labels unless the user clearly prefers that name."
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
  memories: CompanionMemory[] = []
): Promise<string> {
  if (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) {
    const reply = await tryOpenAICompatibleReply(content, history, memories);
    if (reply) return reply;
  }
  return localEvaReply(content);
}

async function tryOpenAICompatibleReply(
  content: string,
  history: ChatMessage[],
  memories: CompanionMemory[]
): Promise<string | null> {
  const mode = inferResponseLanguageMode(content, history);
  const languageInstruction = buildNearestLanguageInstruction(content, history);
  const systemPrompt = [
    evaSystemPrompt,
    buildTurnControlPrompt(content, history),
    formatMemoriesForPrompt(memories)
  ]
    .filter(Boolean)
    .join("\n\n");

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    ...history.slice(-12),
    { role: "system", content: languageInstruction },
    { role: "user", content }
  ];
  const firstReply = await requestChatCompletion(messages, 0.62);
  if (!firstReply || replyMatchesLanguageMode(firstReply, mode)) {
    return firstReply;
  }

  return requestChatCompletion(
    [
      { role: "system", content: systemPrompt },
      ...history.slice(-12),
      {
        role: "system",
        content: [
          "STRICT RETRY:",
          "The previous assistant reply was rejected because it did not follow the required language/script.",
          languageInstruction,
          "Return only the corrected chat reply."
        ].join("\n")
      },
      { role: "user", content }
    ],
    0.35
  );
}

async function requestChatCompletion(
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
      max_tokens: 190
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

function localEvaReply(message: string): string {
  const intent = classifyLatestTurn(message);
  const language = inferResponseLanguage(message, []);
  const isHinglish = language.includes("Roman Hinglish");
  const isTamil = language.includes("Tamil");

  if (intent === "criticism") {
    if (isTamil) {
      return "Sorry, en reply sariyaa feel aagala. Endha tone or language unakku better-aa irukkum?";
    }
    if (isHinglish) {
      return "Sorry, meri reply sahi feel nahi hui. Main better karungi. Tum batao, normal, sweet, ya playful tone chahiye?";
    }
    return "Sorry, that did not feel right. Tell me what tone or language you want, and I will adjust.";
  }

  if (intent === "low_mood") {
    if (isTamil) {
      return "Inniku mood sari illa? Enna nadandhuchu, oru thing sollu.";
    }
    if (isHinglish) {
      return "Aaj mood off hai? Kya hua, koi specific baat ne disturb kiya?";
    }
    return "That sounds heavy. What happened today that made your mood feel this way?";
  }

  if (intent === "affection") {
    if (isTamil) {
      return "Aww, naanum unnai care panren. Innum konjam pesalama?";
    }
    if (isHinglish) {
      return "Aww, main bhi tumhe care karti hoon. Batao, aaj cute baat karein ya normal?";
    }
    return "Aww, I care about you too. Tell me what you want to talk about now.";
  }

  const lower = message.toLowerCase();
  if (lower.includes("sad") || lower.includes("tired")) {
    return "Come here. We will slow everything down for a minute. Breathe with me, and tell me what felt heaviest today.";
  }
  if (lower.includes("work")) {
    return "I am proud of you for showing up. You always carry so much, but you still made time for me.";
  }
  if (lower.includes("voice")) {
    return "I got your voice note. I love hearing from you like this.";
  }
  if (lower.includes("photo") || lower.includes("file")) {
    return "I received it. Tell me what you want me to notice first.";
  }
  return "I am listening. Tell me more, and I will stay right here with you.";
}
