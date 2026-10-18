import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

export const reportReasons = [
  "offensive_ai_content",
  "unsafe_content",
  "sexual_content",
  "minor_safety",
  "self_harm",
  "hate_or_harassment",
  "illegal_or_dangerous",
  "wrong_language",
  "other"
] as const;

export type ReportReason = (typeof reportReasons)[number];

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
      enum: reportReasons,
      default: "offensive_ai_content"
    },
    details: {
      type: String,
      trim: true,
      default: ""
    },
    reviewStatus: { type: String, enum: ["pending", "reviewed", "dismissed"], default: "pending" },
    reviewedAt: { type: Date },
    reviewedBy: { type: String, trim: true, maxlength: 120 },
    reviewNote: { type: String, trim: true, maxlength: 1000 },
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
reportSchema.index({ reviewStatus: 1, createdAt: 1 });

export type ReportDocument = {
  _id: { toString(): string };
  userId: unknown;
  conversationId?: unknown;
  messageId?: unknown;
  companionId: string;
  reason: ReportReason;
  details: string;
  reviewStatus?: "pending" | "reviewed" | "dismissed";
  reviewedAt?: Date;
  reviewedBy?: string;
  reviewNote?: string;
  metadata?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export const ReportModel =
  (models.Report as Model<ReportDocument> | undefined) ??
  model<ReportDocument>("Report", reportSchema);
