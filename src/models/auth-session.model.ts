import mongoose from "mongoose";
const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  refreshHash: { type: String, required: true },
  tokenId: { type: String, required: true },
  previousHash: String,
  previousUntil: Date,
  revokedAt: Date,
  expiresAt: { type: Date, required: true }
}, { timestamps: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
type AuthSession = mongoose.InferSchemaType<typeof schema>;
export const AuthSessionModel = (mongoose.models.AuthSession as mongoose.Model<AuthSession> | undefined) ?? mongoose.model<AuthSession>("AuthSession", schema);
