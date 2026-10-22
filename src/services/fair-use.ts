import { createHash } from "node:crypto";
import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { SecurityCounterModel } from "../models/security-counter.model.js";
import { reserveSecurityBudget } from "./auth-codes.js";
import { getVoiceBillingPeriod } from "./voice-billing-period.js";

export function dailyWindow(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return { day, resetsAt: new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000) };
}

export function fairUsePolicy(premium: boolean) {
  return {
    dailyMessages: premium ? env.PREMIUM_DAILY_MESSAGE_LIMIT : null,
    voiceNoteMaxSeconds: env.VOICE_MAX_SECONDS,
    dailyVoiceInputSeconds: null,
    billingPeriodVoiceInputSeconds: premium ? env.VOICE_BILLING_PERIOD_SECONDS_PREMIUM : null,
    voiceAllowancePeriod: premium ? "billing_cycle" : "lifetime",
    lifetimeVoiceNotes: premium ? null : 1,
    dailySpeechCharacters: premium ? null : env.TTS_DAILY_CHARACTERS_FREE,
    billingPeriodSpeechCharacters: premium ? env.TTS_BILLING_PERIOD_CHARACTERS_PREMIUM : null,
    speechAllowancePeriod: premium ? "billing_cycle" : "daily",
    resetsAt: dailyWindow().resetsAt.toISOString(), resetTimezone: "UTC"
  };
}

export async function reservePremiumMessage(userId: string): Promise<string> {
  const { day, resetsAt } = dailyWindow();
  try {
    await reserveSecurityBudget(`premium-chat:${userId}:${day}`, env.PREMIUM_DAILY_MESSAGE_LIMIT, resetsAt);
    return day;
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 429) {
      throw new AppError(`Your ${env.PREMIUM_DAILY_MESSAGE_LIMIT}-message daily fair-use allowance is used up. It resets at ${resetsAt.toISOString()} (midnight UTC).`, "FAIR_USE_LIMIT_REACHED", 429);
    }
    throw error;
  }
}

export async function releasePremiumMessage(userId: string, day: string): Promise<void> {
  const _id = createHash("sha256").update(`premium-chat:${userId}:${day}`).digest("hex");
  await SecurityCounterModel.updateOne({ _id, count: { $gt: 0 } }, { $inc: { count: -1 } });
}

export async function reserveSpeechCharacters(userId: string, premium: boolean, text: string): Promise<void> {
  const { day, resetsAt } = dailyWindow();
  const period = premium ? await getVoiceBillingPeriod(userId) : null;
  const key = period ? `speech-cycle:${userId}:${period.cycleId}` : `speech:${userId}:${day}`;
  const limit = premium ? env.TTS_BILLING_PERIOD_CHARACTERS_PREMIUM : env.TTS_DAILY_CHARACTERS_FREE;
  // Grace-period extensions must not erase usage from the original paid cycle.
  const expiresAt = period ? new Date(period.endsAt.getTime() + 90 * 86400_000) : resetsAt;
  try {
    await reserveSecurityBudget(key, limit, expiresAt, [...text].length);
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 429) {
      throw new AppError(premium
        ? "Your spoken-reply allowance for this billing cycle is used up. It renews with your next paid billing cycle. Replies continue as text."
        : "Today's spoken-reply allowance is used up. Replies continue as text until midnight UTC.", "SPEECH_LIMIT_REACHED", 429);
    }
    throw error;
  }
}
