import type { ConversationPreferences, PromptHistoryMessage } from "./companion-prompt.js";

const sentences = new Intl.Segmenter(undefined, {granularity:"sentence"});
const normalized = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function replyQualityIssues(reply: string, content: string, history: PromptHistoryMessage[], preferences: ConversationPreferences): string[] {
  const issues: string[] = [];
  if (preferences.noEmoji && /\p{Extended_Pictographic}/u.test(reply)) issues.push("Respect the user's no-emoji preference.");
  if (preferences.noQuestions && /[?\u061f\uff1f]/u.test(reply)) issues.push("Do not append questions unless essential for immediate safety or an explicitly requested task.");
  const parts = [...sentences.segment(reply)].map(part => normalized(part.segment));
  const closing = parts.at(-1);
  // Do not penalize a short factual answer or an explicit request to repeat it.
  if (parts.length > 1 && closing && closing.length >= 24 && !/\b(?:repeat|again|remember|yaad|dobara|phir se)\b/i.test(content)) {
    const repeated = history.filter(message => message.role === "assistant").slice(-3)
      .some(message => [...sentences.segment(message.content)].some(part => normalized(part.segment) === closing));
    if (repeated) issues.push("Remove the repeated closing sentence; respond to the new detail without replacing it with another stock reassurance.");
  }
  return issues;
}
