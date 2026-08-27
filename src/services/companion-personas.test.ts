import { describe, expect, it } from "vitest";

import { buildCompanionPersonaPrompt, companionPersonas, getCompanionPersona } from "./companion-personas.js";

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

  it("builds a character prompt without telling the model to introduce itself as AI", () => {
    const prompt = buildCompanionPersonaPrompt("riya");

    expect(prompt).toContain("Current companion character: Riya.");
    expect(prompt).toContain("born in Delhi");
    expect(prompt).toContain("Do not introduce yourself as an AI");
    expect(prompt).toContain("Riya is feminine");
    expect(prompt).toContain("main karti hoon");
    expect(prompt).toContain("meri jaan");
    expect(prompt).toContain("If the user directly asks whether you are AI or real");
  });
});
