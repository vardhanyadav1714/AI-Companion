import { describe, expect, it } from "vitest";

import {
  buildTurnControlPrompt,
  classifyLatestTurn,
  inferResponseLanguage
} from "./companion-prompt.js";

describe("companion prompt controls", () => {
  it("treats a bad mood message as low mood, not criticism", () => {
    const message = "mera mood toh acha nahi hai aaj";

    expect(classifyLatestTurn(message)).toBe("low_mood");
    expect(inferResponseLanguage(message, [])).toContain("Roman Hinglish");
    expect(buildTurnControlPrompt(message, [])).toContain("mood is not good");
  });

  it("treats direct negative feedback about Eva as criticism", () => {
    const message = "tum bekar ho mujhe achi nahi lagti";

    expect(classifyLatestTurn(message)).toBe("criticism");
    expect(buildTurnControlPrompt(message, [])).toContain("criticizing Eva");
  });

  it("handles typo-heavy Roman Hinglish criticism from chat", () => {
    expect(classifyLatestTurn("tum bahut achi naho ho")).toBe("criticism");
    expect(classifyLatestTurn("tum bahut bekar jp")).toBe("criticism");
    expect(classifyLatestTurn("mujhe achi nahi lagti")).toBe("criticism");
  });

  it("does not treat unrelated hate statements as Eva criticism", () => {
    expect(classifyLatestTurn("i hate my job today")).toBe("default");
  });

  it("keeps affection separate from criticism and low mood", () => {
    expect(classifyLatestTurn("hey i lobe u")).toBe("affection");
    expect(classifyLatestTurn("i miss ypu")).toBe("affection");
  });

  it("locks replies to Roman Hinglish when requested", () => {
    const prompt = buildTurnControlPrompt("talk in hinglish", []);

    expect(classifyLatestTurn("talk in hinglish")).toBe("language_switch");
    expect(prompt).toContain("Roman Hinglish");
    expect(prompt).toContain("Do not use Devanagari");
  });

  it("carries forward the last explicit language preference", () => {
    const language = inferResponseLanguage("okay batao", [
      { role: "user", content: "talk in hinglish" },
      { role: "assistant", content: "Haan, main Hinglish me baat karungi." }
    ]);

    expect(language).toContain("Roman Hinglish");
  });

  it("detects Tamil script as the response language", () => {
    expect(inferResponseLanguage("\u0B8E\u0BA9\u0BCD\u0BA9\u0BC8 \u0BAA\u0BC1\u0BB0\u0BBF\u0BAF\u0BC1\u0BA4\u0BBE", [])).toContain(
      "Tamil script"
    );
  });
});
