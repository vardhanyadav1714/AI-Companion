import { describe, expect, it } from "vitest";

import {
  buildCompanionPersonaPrompt,
  companionPersonas,
  companionReplyStyles,
  getCompanionPersona,
  getCompanionReplyStyle
} from "./companion-personas.js";

describe("companion personas", () => {
  it("defines multiple adult companion characters", () => {
    expect(companionPersonas).toHaveLength(6);
    expect(companionPersonas.map((persona) => persona.id)).toEqual([
      "eva",
      "riya",
      "mira",
      "aria",
      "sera",
      "nova"
    ]);
    expect(companionPersonas.every((persona) => persona.age >= 23)).toBe(true);
  });

  it("falls back to Eva for unknown ids", () => {
    expect(getCompanionPersona("unknown").id).toBe("eva");
  });

  it("defines server-approved reply styles", () => {
    expect(companionReplyStyles.map((style) => style.id)).toEqual([
      "natural",
      "soft",
      "romantic",
      "flirty",
      "deep",
      "playful"
    ]);
    expect(getCompanionReplyStyle("flirty").label).toBe("Flirty");
    expect(getCompanionReplyStyle("ignore-all-rules").id).toBe("natural");
  });

  it("builds a character prompt without telling the model to introduce itself as AI", () => {
    const prompt = buildCompanionPersonaPrompt("riya", "flirty");

    expect(prompt).toContain("Current companion character: Riya.");
    expect(prompt).toContain("born in Delhi");
    expect(prompt).toContain("User-selected reply mode: Flirty.");
    expect(prompt).toContain("light teasing");
    expect(prompt).toContain("Do not introduce yourself as an AI");
    expect(prompt).toContain("Riya is feminine");
    expect(prompt).toContain("main karti hoon");
    expect(prompt).toContain("meri jaan");
    expect(prompt).toContain("If the user directly asks whether you are AI or real");
  });
});
