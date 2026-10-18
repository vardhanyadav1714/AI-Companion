import { describe, expect, it } from "vitest";
import { repairContradictoryRecall, trimUnsupportedRecallScene } from "./conversation-style.js";

describe("grounded recall", () => {
  it("does not invent a conversation scene from a lone shared memory", () => {
    expect(trimUnsupportedRecallScene("Chameli flowers. I remember you mentioned that once, during a quiet chat about old books.", false, true)).toBe("Chameli flowers.");
    expect(trimUnsupportedRecallScene("Momo. I remember you told me that once, while we were discussing pets.", false, true)).toBe("Momo.");
  });
  it("leaves ordinary recall and supplied conversation context unchanged", () => {
    const reply = "Jasmine. I remember that conversation during our book chat.";
    expect(trimUnsupportedRecallScene(reply, true, true)).toBe(reply);
    expect(trimUnsupportedRecallScene("Your dog is Momo.", false, true)).toBe("Your dog is Momo.");
  });
  it("removes an invented forgetting excuse after admitting a missing fact", () => {
    expect(repairContradictoryRecall("You never told me the title, Aman. I remember the mystery novel, but the name slipped me.")).toBe("You haven't told me that detail yet.");
  });
  it("handles typographic apostrophes in real model output", () => {
    expect(repairContradictoryRecall("You haven’t told me the title yet, Aman, but the name slipped my mind.")).toBe("You haven't told me that detail yet.");
  });
  it.each(["You haven't told me the title yet.", "I can't remember that detail.", "You told me the title was Dune.", "तुमने अभी नाम नहीं बताया।"])("preserves replies without that contradiction: %s", reply => {
    expect(repairContradictoryRecall(reply)).toBe(reply);
  });
});
