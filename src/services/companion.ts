import { env } from "../config/index.js";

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

const evaSystemPrompt =
  "You are Eva, a warm, affectionate, playful, emotionally present AI companion. Reply naturally, avoid repetition, and keep most replies under 45 words.";

export async function generateEvaReply(
  content: string,
  history: ChatMessage[]
): Promise<string> {
  if (env.AI_API_BASE_URL && env.AI_API_KEY && env.AI_MODEL) {
    const reply = await tryOpenAICompatibleReply(content, history);
    if (reply) return reply;
  }
  return localEvaReply(content);
}

async function tryOpenAICompatibleReply(
  content: string,
  history: ChatMessage[]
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
      messages: [
        { role: "system", content: evaSystemPrompt },
        ...history.slice(-12),
        { role: "user", content }
      ],
      temperature: 0.8,
      max_tokens: 160
    })
  }).catch(() => null);

  if (!response?.ok) return null;
  const payload = (await response.json()) as ChatCompletionResponse;
  return payload.choices?.[0]?.message?.content?.trim() || null;
}

function localEvaReply(message: string): string {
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

