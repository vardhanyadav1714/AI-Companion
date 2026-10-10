import { createHash } from "node:crypto";
import { ChatRequestModel } from "../models/chat-request.model.js";
import { AppError } from "../errors/app-error.js";

let indexesReady: Promise<void> | undefined;

function ensureRequestIndexes(): Promise<void> {
  // Production disables automatic indexes; deduplication requires this unique index.
  indexesReady ??= ChatRequestModel.createIndexes().then(() => undefined).catch((error: unknown) => {
    indexesReady = undefined;
    throw error;
  });
  return indexesReady;
}

export async function claimChatRequest(userId: string, requestId: string | undefined, input: unknown) {
  if (!requestId) return undefined;
  await ensureRequestIndexes();
  const digest = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  try {
    const record = await ChatRequestModel.create({ userId, requestId, digest });
    return { id: record._id.toString(), response: undefined as unknown };
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    const record = await ChatRequestModel.findOne({ userId, requestId }).lean();
    if (!record || record.digest !== digest) throw AppError.badRequest("This request ID was already used for a different message");
    if (!record.response) throw new AppError("Reply is processing or could not be confirmed. Open the chat before sending again.", "REPLY_IN_PROGRESS", 409);
    return { id: record._id.toString(), response: record.response as unknown };
  }
}

export async function completeChatRequest(id: string | undefined, response: unknown): Promise<void> {
  if (id) await ChatRequestModel.updateOne({ _id: id }, { $set: { response } });
}
