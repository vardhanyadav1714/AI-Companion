import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const emailCodeSchema = new Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true
    },
    name: {
      type: String,
      trim: true,
      default: ""
    },
    codeHash: {
      type: String,
      required: true
    },
    purpose: {
      type: String,
      required: true,
      enum: ["sign_in", "account_deletion"],
      default: "sign_in",
      index: true
    },
    attempts: {
      type: Number,
      required: true,
      default: 0
    },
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

export type EmailCodeDocument = {
  _id: { toString(): string };
  email: string;
  name?: string | null;
  codeHash: string;
  purpose?: "sign_in" | "account_deletion";
  attempts: number;
  expiresAt: Date;
  consumedAt?: Date | null;
};

export const EmailCodeModel =
  (models.EmailCode as Model<EmailCodeDocument> | undefined) ??
  model<EmailCodeDocument>("EmailCode", emailCodeSchema);
