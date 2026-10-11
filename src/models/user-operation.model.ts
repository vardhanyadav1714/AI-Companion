import mongoose from "mongoose";
const schema = new mongoose.Schema({ userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true }, expiresAt: { type: Date, required: true } });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
type UserOperation = mongoose.InferSchemaType<typeof schema>;
export const UserOperationModel = (mongoose.models.UserOperation as mongoose.Model<UserOperation> | undefined) ?? mongoose.model<UserOperation>("UserOperation", schema);
