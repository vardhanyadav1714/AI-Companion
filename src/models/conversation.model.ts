import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const conversationSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
      ref: "User"
    },
    companionId: {
      type: String,
      required: true,
      default: "eva",
      trim: true
    },
    title: {
      type: String,
      required: true,
      default: "Eva",
      trim: true
    },
    lastMessageAt: {
      type: Date,
      required: true,
      default: Date.now,
      index: true
    }
  },
  {
    timestamps: true
  }
);

conversationSchema.index({ userId: 1, lastMessageAt: -1 });

export type ConversationDocument = {
  _id: { toString(): string };
  userId: unknown;
  companionId: string;
  title: string;
  lastMessageAt: Date;
};

export const ConversationModel =
  (models.Conversation as Model<ConversationDocument> | undefined) ??
  model<ConversationDocument>("Conversation", conversationSchema);
