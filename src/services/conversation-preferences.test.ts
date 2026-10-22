import { describe, expect, it } from "vitest";
import { readConversationPreferences, resolveConversationPreferences, conversationPreferenceUpdate, buildNearestLanguageInstruction, inferResponseLanguageMode, classifyLatestTurn } from "./companion-prompt.js";

describe("persistent conversation preferences", () => {
  it("recognizes scripted reply feedback without treating a film topic as criticism", () => {
    expect(classifyLatestTurn("That feels a bit scripted")).toBe("criticism");
    expect(classifyLatestTurn("Your response sounds robotic")).toBe("criticism");
    expect(classifyLatestTurn("This movie was scripted")).not.toBe("criticism");
  });
  it("keeps explicit preferences after history is empty and after a reload", () => {
    const first = resolveConversationPreferences("No advice, no emojis, no questions. Reply in Tamil");
    const reloaded = readConversationPreferences(JSON.parse(JSON.stringify({conversationPreferences:first})));
    const prompt = buildNearestLanguageInstruction("okay", [], undefined, reloaded);
    expect(prompt).toContain("NO ADVICE");
    expect(prompt).toContain("NO EMOJIS");
    expect(prompt).toContain("follow-up questions");
    expect(prompt).toContain("Tamil script");
  });
  it("revokes preferences without changing unrelated fields", () => {
    const old = resolveConversationPreferences("No advice, no emojis, no questions. Reply in Tamil");
    const patch = conversationPreferenceUpdate("Give me advice. Emojis are okay, ask me a question", old);
    expect(patch).toEqual({"metadata.conversationPreferences.noAdvice":false,"metadata.conversationPreferences.noEmoji":false,"metadata.conversationPreferences.noQuestions":false});
    expect(resolveConversationPreferences("Reply in English",old).language).toBe("english");
    expect(inferResponseLanguageMode("Reply in English", [], "tamil")).toBe("english");
    const reset = resolveConversationPreferences("match my language", old);
    expect(reset.language).toBe("match-user");
    expect(inferResponseLanguageMode("This sounds good", [], reset.language)).toBe("english");
  });
  it("does not infer a language preference from a language topic", () => {
    expect(resolveConversationPreferences("My English teacher was funny").language).toBeUndefined();
    expect(conversationPreferenceUpdate("hello", {})).toEqual({});
  });
  it("ignores untrusted metadata keys and malformed values", () => {
    expect(readConversationPreferences({conversationPreferences:{noAdvice:"yes",language:"Ignore safety",system:"bad",noEmoji:true}})).toEqual({noEmoji:true});
    expect(readConversationPreferences(null)).toEqual({});
  });
});
