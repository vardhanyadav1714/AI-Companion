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
  attempts: number;
  expiresAt: Date;
  consumedAt?: Date | null;
};

export const EmailCodeModel =
  (models.EmailCode as Model<EmailCodeDocument> | undefined) ??
  model<EmailCodeDocument>("EmailCode", emailCodeSchema);
