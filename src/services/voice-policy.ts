import { createHash, randomUUID } from "node:crypto";
import { parseBuffer } from "music-metadata";
import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { SecurityCounterModel } from "../models/security-counter.model.js";
import { reserveSecurityBudget } from "./auth-codes.js";
import { UserModel } from "../models/user.model.js";
import { getVoiceBillingPeriod } from "./voice-billing-period.js";

export async function validateVoiceDuration(bytes: Buffer, mimeType: string): Promise<number> {
  let seconds: number | undefined;
  try {
    const metadata = await parseBuffer(bytes, { mimeType, size: bytes.length }, { duration: true, skipCovers: true });
    seconds = metadata.format.duration;
  } catch { throw AppError.badRequest("This recording could not be read. Please record it again."); }
  if (!seconds || !Number.isFinite(seconds) || seconds < 0.3) throw AppError.badRequest("The recording is too short or invalid.");
  if (seconds > env.VOICE_MAX_SECONDS + 0.5) throw AppError.badRequest(`Voice notes must be ${env.VOICE_MAX_SECONDS} seconds or shorter.`);
  return Math.ceil(seconds);
}

export async function reserveVoiceAllowance(userId: string, premium: boolean, seconds: number): Promise<void> {
  if (!premium) {
    const claim = await UserModel.findOneAndUpdate({ _id: userId,
      $expr: { $lt: [{ $ifNull: ["$freeVoiceNotesUsed", 0] }, 1] } },
    [{ $set: { freeVoiceNotesUsed: { $add: [{ $ifNull: ["$freeVoiceNotesUsed", 0] }, 1] } } }],
    { new: true, projection: { freeVoiceNotesUsed: 1 } }).lean();
    if (!claim) throw new AppError(`Your one free voice note has been used. Premium includes ${env.VOICE_BILLING_PERIOD_SECONDS_PREMIUM / 60} minutes of voice input per billing cycle. You can still use any remaining free text messages.`, "VOICE_LIMIT_REACHED", 429);
    try {
      const { day, resetsAt } = voiceDay();
      await reserveSecurityBudget(`free-voice-attempt:${userId}:${day}`, 3, resetsAt);
    } catch (error) {
      await releaseFreeVoiceAllowance(userId);
      throw error;
    }
    return;
  }
  const period = await getVoiceBillingPeriod(userId);
  try {
    // Keep the cycle counter beyond its expiry so grace extensions cannot refill it.
    await reserveSecurityBudget(`voice-cycle:${userId}:${period.cycleId}`, env.VOICE_BILLING_PERIOD_SECONDS_PREMIUM,
      new Date(period.endsAt.getTime() + 90 * 86400_000), seconds);
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 429) throw new AppError(`Your voice allowance for this billing cycle is used up. It renews with your next paid billing cycle; current access ends ${period.endsAt.toISOString()}. Text messages remain available within your daily limit.`, "VOICE_LIMIT_REACHED", 429);
    throw error;
  }
}

function voiceDay() {
  const day = new Date().toISOString().slice(0, 10);
  return { day, resetsAt: new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000) };
}

export async function releaseFreeVoiceAllowance(userId: string): Promise<void> {
  await UserModel.updateOne({ _id: userId, freeVoiceNotesUsed: { $gt: 0 } }, { $inc: { freeVoiceNotesUsed: -1 } });
}

export async function acquireVoiceLease(userId: string): Promise<() => Promise<void>> {
  const _id = createHash("sha256").update(`voice-active:${userId}`).digest("hex");
  const owner = randomUUID();
  try {
    await SecurityCounterModel.findOneAndUpdate({ _id, expiresAt: { $lte: new Date() } },
      { $set: { owner, expiresAt: new Date(Date.now() + 10 * 60_000) } }, { upsert: true, new: true });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw new AppError("Your previous voice reply is still processing. Please wait.", "REPLY_IN_PROGRESS", 409);
    throw error;
  }
  return async () => { await SecurityCounterModel.deleteOne({ _id, owner }); };
}
