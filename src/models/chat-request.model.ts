import mongoose from "mongoose";
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  requestId: { type: String, required: true },
  digest: { type: String, required: true },
  response: { type: mongoose.Schema.Types.Mixed },
  createdAt: { type: Date, default: Date.now }
});
schema.index({ userId: 1, requestId: 1 }, { unique: true });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 86400 });
type ChatRequest = mongoose.InferSchemaType<typeof schema>;
export const ChatRequestModel: mongoose.Model<ChatRequest> =
  (mongoose.models.ChatRequest as mongoose.Model<ChatRequest> | undefined) ?? mongoose.model<ChatRequest>("ChatRequest", schema);
