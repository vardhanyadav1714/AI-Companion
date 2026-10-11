import { createHash, createHmac } from "node:crypto";
import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { EmailCodeModel } from "../models/email-code.model.js";
import { SecurityCounterModel } from "../models/security-counter.model.js";

export function hashAuthSecret(scope: string, value: string): string {
  return createHmac("sha256", env.JWT_SECRET).update(`${scope}:${value}`).digest("hex");
}
export async function reserveSecurityBudget(scope: string, limit: number, expiresAt: Date, amount = 1): Promise<void> {
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > limit) throw new AppError("Daily allowance exceeded.", "RATE_LIMITED", 429);
  const _id = createHash("sha256").update(scope).digest("hex");
  try {
    await SecurityCounterModel.updateOne({ _id }, { $setOnInsert: { count: 0, expiresAt } }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  // Initialization races must not reject capacity that is still available.
  const record = await SecurityCounterModel.findOneAndUpdate({ _id, count: { $lte: limit - amount } },
    { $inc: { count: amount } }, { new: true });
  if (!record) throw new AppError("Too many requests. Please try again later.", "RATE_LIMITED", 429);
}
export async function reserveEmailCode(email: string): Promise<void> {
  const _id = createHash("sha256").update(`email-cooldown:${email}`).digest("hex");
  try {
    await SecurityCounterModel.findOneAndUpdate({ _id, expiresAt: { $lte: new Date() } },
      { $set: { expiresAt: new Date(Date.now() + 45_000) } }, { upsert: true, new: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    throw new AppError("Please wait before requesting another code.", "RATE_LIMITED", 429);
  }
  const day = new Date().toISOString().slice(0, 10);
  await reserveSecurityBudget(`email-code:${email}:${day}`, 10, new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000));
}
export async function consumeEmailCode(email: string, code: string, purpose: "sign_in" | "account_deletion") {
  const purposeFilter = purpose === "sign_in" ? { $or: [{ purpose }, { purpose: { $exists: false } }] } : { purpose };
  const latest = await EmailCodeModel.findOne({ email, ...purposeFilter }).sort({ createdAt: -1 });
  if (!latest) throw AppError.badRequest("Confirmation code is incorrect or expired.");
  const reservation = await EmailCodeModel.findOneAndUpdate({ _id: latest._id,
    consumedAt: { $exists: false }, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } },
    { $inc: { attempts: 1 } }, { new: true, sort: { createdAt: -1 } });
  if (!reservation || reservation.codeHash !== hashAuthSecret(email, code)) {
    throw AppError.badRequest("Confirmation code is incorrect, expired, or has too many attempts.");
  }
  const consumed = await EmailCodeModel.findOneAndUpdate({ _id: reservation._id,
    consumedAt: { $exists: false }, codeHash: reservation.codeHash, expiresAt: { $gt: new Date() } },
    { $set: { consumedAt: new Date() } }, { new: true });
  if (!consumed) throw AppError.badRequest("Confirmation code has already been used. Request a new code.");
  return consumed;
}
