import { describe, expect, it } from "vitest";
import { repairContradictoryRecall } from "./conversation-style.js";

describe("grounded recall", () => {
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
