import mongoose, { Schema, type Model, type InferSchemaType } from "mongoose";

const schema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, index: true },
  slot: { type: Number, required: true },
  name: { type: String, required: true },
  age: { type: Number, required: true },
  avatarId: { type: String, required: true },
  traits: { type: [String], required: true },
  interests: { type: String, default: "" },
  backstory: { type: String, default: "" },
  language: { type: String, required: true },
  conversationStyle: { type: String, required: true },
  archived: { type: Boolean, default: false }
}, { timestamps: true });
// A bounded slot pool enforces the per-account limit even during concurrent creates.
schema.index({ userId: 1, slot: 1 }, { unique: true });
type CustomCompanionDocument = InferSchemaType<typeof schema>;
export const CustomCompanionModel = (mongoose.models.CustomCompanion as Model<CustomCompanionDocument> | undefined)
  ?? mongoose.model<CustomCompanionDocument>("CustomCompanion", schema);
