import { expect, it } from "vitest";
import { boundedChatHistory, type HistoryMessage } from "./chat-history.js";

const history: HistoryMessage[] = [
  { role: "user", content: "old message" },
  { role: "assistant", content: "recent reply" },
  { role: "user", content: "latest" }
];
it("keeps the most recent messages in their original order", () => {
  expect(boundedChatHistory(history, 2, 100)).toEqual(history.slice(1));
});
it("bounds history characters without truncating individual messages", () => {
  expect(boundedChatHistory(history, 8, 18)).toEqual(history.slice(1));
});
it("does not send an oversized message or skip across missing context", () => {
  expect(boundedChatHistory(history, 8, 5)).toEqual([]);
});
