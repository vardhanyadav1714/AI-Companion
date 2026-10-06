import mongoose from "mongoose";

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true, ref: "User" },
  key: { type: String, required: true, unique: true },
  mimeType: { type: String, required: true },
  size: { type: Number, required: true },
  ready: { type: Boolean, default: false }
}, { timestamps: true });

type Media = mongoose.InferSchemaType<typeof schema>;
export const MediaModel: mongoose.Model<Media> =
  (mongoose.models.Media as mongoose.Model<Media> | undefined) ?? mongoose.model<Media>("Media", schema);
