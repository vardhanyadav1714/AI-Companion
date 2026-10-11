import mongoose from "mongoose";
const schema = new mongoose.Schema({ _id: String, count: { type: Number, default: 0 }, expiresAt: Date, owner: String });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
type SecurityCounter = mongoose.InferSchemaType<typeof schema>;
export const SecurityCounterModel = (mongoose.models.SecurityCounter as mongoose.Model<SecurityCounter> | undefined) ?? mongoose.model<SecurityCounter>("SecurityCounter", schema);
