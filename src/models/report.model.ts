import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const reportSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
      ref: "User"
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      index: true,
      ref: "Conversation"
    },
    messageId: {
      type: Schema.Types.ObjectId,
      index: true,
      ref: "Message"
    },
    companionId: {
      type: String,
      trim: true,
      index: true,
      default: "eva"
    },
    reason: {
      type: String,
      required: true,
      enum: ["offensive_ai_content", "unsafe_content", "wrong_language", "other"],
      default: "offensive_ai_content"
    },
    details: {
      type: String,
      trim: true,
      default: ""
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {}
    }
  },
  {
    timestamps: true
  }
);

reportSchema.index({ userId: 1, createdAt: -1 });

export type ReportDocument = {
  _id: { toString(): string };
  userId: unknown;
  conversationId?: unknown;
  messageId?: unknown;
  companionId: string;
  reason: "offensive_ai_content" | "unsafe_content" | "wrong_language" | "other";
  details: string;
  metadata?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export const ReportModel =
  (models.Report as Model<ReportDocument> | undefined) ??
  model<ReportDocument>("Report", reportSchema);
