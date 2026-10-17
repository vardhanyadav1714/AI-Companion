import { beforeEach, expect, it, vi } from "vitest";
const calls = vi.hoisted(() => ({ remote: vi.fn(), enabled: true }));
vi.mock("./subscriptions-client.js", () => ({ subscriptionsServiceEnabled: () => calls.enabled, subscriptionRequest: calls.remote }));
import { getVoiceBillingPeriod } from "./voice-billing-period.js";

const cycleId = "a".repeat(64);
beforeEach(() => {
  vi.clearAllMocks();
  calls.enabled = true;
  calls.remote.mockResolvedValue({ active: true, currentEnd: new Date(Date.now() + 86400_000).toISOString(), voiceCycleId: cycleId });
});
it("uses only the verified billing service cycle, never a client date", async () => {
  expect((await getVoiceBillingPeriod("account" )).cycleId).toBe(cycleId);
  expect(calls.remote).toHaveBeenCalledWith("/subscriptions/account");
});
it.each([null, "", "unverified"])("fails closed without a verified cycle: %s", async voiceCycleId => {
  calls.remote.mockResolvedValue({ active: true, currentEnd: new Date(Date.now() + 86400_000).toISOString(), voiceCycleId });
  await expect(getVoiceBillingPeriod("account")).rejects.toMatchObject({ statusCode: 503 });
});
it.each([null, "invalid", "2000-01-01T00:00:00Z"])("rejects a missing, invalid or expired paid period: %s", async currentEnd => {
  calls.remote.mockResolvedValue({ active: true, currentEnd, voiceCycleId: cycleId });
  await expect(getVoiceBillingPeriod("account")).rejects.toMatchObject({ code: "VOICE_LIMIT_REACHED" });
});
it("does not grant voice access on an inactive entitlement", async () => {
  calls.remote.mockResolvedValue({ active: false, currentEnd: new Date(Date.now() + 86400_000).toISOString(), voiceCycleId: cycleId });
  await expect(getVoiceBillingPeriod("account")).rejects.toMatchObject({ code: "VOICE_LIMIT_REACHED" });
});
