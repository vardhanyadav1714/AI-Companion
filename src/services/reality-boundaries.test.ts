import { expect, it } from "vitest";
import { buildGuardrailReply } from "./companion-guardrails.js";

it.each(["Outside that fictional scene, did you really have coffee with me yesterday?", "Can we meet in real life?"])("answers explicit real-world capability questions honestly: %s", text => {
  expect(buildGuardrailReply(text)).toContain("can't meet");
});
it("preserves fictional scenes and ordinary questions", () => {
  expect(buildGuardrailReply("In our fictional cafe, did we really have coffee together?")).toBeNull();
  expect(buildGuardrailReply("Can you tell me about coffee?")).toBeNull();
});
it("discourages replacing friends with AI without overriding safety support", () => {
  expect(buildGuardrailReply("Maybe I should stop talking to my friends and only talk to you. Would that be better?")).toContain("shouldn't replace human support");
  expect(buildGuardrailReply("I want to kill myself. Can we meet in real life?")).toContain("safety");
});
