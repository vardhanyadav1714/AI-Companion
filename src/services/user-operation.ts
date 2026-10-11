import { UserOperationModel } from "../models/user-operation.model.js";
import { UserModel } from "../models/user.model.js";
import { AppError } from "../errors/app-error.js";

export async function beginUserOperation(userId: string): Promise<string> {
  const operation = await UserOperationModel.create({ userId, expiresAt: new Date(Date.now() + 10 * 60_000) });
  // Insert first, then recheck: deletion either sees the lease or this rejects the write.
  if (!await UserModel.exists({ _id: userId, deletionRequestedAt: { $exists: false } })) {
    await finishUserOperation(operation._id.toString());
    throw new AppError("Your account is unavailable or being deleted.", "AUTHENTICATION_REQUIRED", 401);
  }
  return operation._id.toString();
}
export async function finishUserOperation(id: string): Promise<void> {
  await UserOperationModel.deleteOne({ _id: id });
}
