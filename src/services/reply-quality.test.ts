import { expect, it } from "vitest";
import { replyQualityIssues } from "./reply-quality.js";

it("detects a repeated closing without penalizing a requested repeated fact", () => {
  const history=[{role:"assistant" as const,content:"That was rough. I am always here to listen to you."}];
  expect(replyQualityIssues("Okay. I am always here to listen to you.", "My dog is called Milo", history, {})).toHaveLength(1);
  expect(replyQualityIssues("Okay. I am always here to listen to you.", "Repeat your last reply", history, {})).toEqual([]);
  expect(replyQualityIssues("I am always here to listen to you.", "hello", history, {})).toEqual([]);
});
it("detects only enabled preferences", () => {
  expect(replyQualityIssues("Hello?", "hello", [], {})).toEqual([]);
  expect(replyQualityIssues("Hello?", "hello", [], {noQuestions:true})).toHaveLength(1);
  expect(replyQualityIssues("Hello \u{1f642}", "hello", [], {noEmoji:true})).toHaveLength(1);
});
