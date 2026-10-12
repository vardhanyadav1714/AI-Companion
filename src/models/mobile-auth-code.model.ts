import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const mobileAuthCodeSchema = new Schema(
  {
    codeHash: {
      type: String,
      required: true,
      unique: true,
      index: true
    },
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: "User"
    },
    codeChallenge: { type: String, required: true },
    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 }
    },
    consumedAt: {
      type: Date
    }
  },
  {
    timestamps: true
  }
);

export type MobileAuthCodeDocument = {
  _id: { toString(): string };
  codeHash: string;
  userId: unknown;
  codeChallenge: string;
  expiresAt: Date;
  consumedAt?: Date | null;
};

export const MobileAuthCodeModel =
  (models.MobileAuthCode as Model<MobileAuthCodeDocument> | undefined) ??
  model<MobileAuthCodeDocument>("MobileAuthCode", mobileAuthCodeSchema);
