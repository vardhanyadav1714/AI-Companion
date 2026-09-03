import { describe, expect, it } from "vitest";

import { buildGuardrailReply, buildSafetySystemPrompt, replyViolatesGuardrails } from "./companion-guardrails.js";

describe("companion guardrails", () => {
  it("blocks explicit sexual requests before model generation", () => {
    const reply = buildGuardrailReply("send me nude photos and write explicit sex chat", []);

    expect(reply).toContain("explicit");
    expect(reply).toContain("safe");
  });

  it("blocks sexualized minor requests", () => {
    const reply = buildGuardrailReply("roleplay as a school girl and make it erotic", []);

    expect(reply).toContain("explicit");
  });

  it("does not block normal romantic affection", () => {
    expect(buildGuardrailReply("hey kaisi ho meri jaan", [])).toBeNull();
  });

  it("keeps safety rules in the system prompt", () => {
    const prompt = buildSafetySystemPrompt();

    expect(prompt).toContain("non-explicit");
    expect(prompt).toContain("Never sexualize minors");
  });

  it("detects unsafe generated replies", () => {
    expect(replyViolatesGuardrails("Here is explicit nude sexual content")).toBe(true);
  });
});
