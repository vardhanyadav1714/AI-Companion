export type HistoryMessage = { role: "user" | "assistant" | "system"; content: string };

// Preserve complete recent turns rather than cutting a message mid-sentence.
export function boundedChatHistory(history: HistoryMessage[], maxMessages: number, maxCharacters: number): HistoryMessage[] {
  const selected: HistoryMessage[] = [];
  let characters = 0;
  for (const message of history.slice(-maxMessages).reverse()) {
    if (characters + message.content.length > maxCharacters) break;
    selected.unshift(message);
    characters += message.content.length;
  }
  return selected;
}
