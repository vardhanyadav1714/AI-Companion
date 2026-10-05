import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const paymentConfirmationSchema = new Schema(
  {
    eventId: { type: String, required: true, trim: true, unique: true },
    userId: { type: String, required: true, trim: true, index: true },
    provider: { type: String, required: true, trim: true },
    status: { type: String, required: true, enum: ["processing", "completed", "failed"], default: "processing" },
    payload: { type: Schema.Types.Mixed },
    delivery: { type: Schema.Types.Mixed },
    emailStatus: { type: String, enum: ["skipped", "sent", "failed"], default: "skipped" },
    lastError: { type: String, default: "" }
  },
  { timestamps: true }
);

export type PaymentConfirmationDocument = {
  updatedAt: Date;
  _id: { toString(): string };
  eventId: string;
  userId: string;
  provider: string;
  status: "processing" | "completed" | "failed";
};

export const PaymentConfirmationModel =
  (models.PaymentConfirmation as Model<PaymentConfirmationDocument> | undefined) ??
  model<PaymentConfirmationDocument>("PaymentConfirmation", paymentConfirmationSchema);
