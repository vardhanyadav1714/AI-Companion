import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const messageSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
      ref: "User"
    },
    conversationId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
      ref: "Conversation"
    },
    role: {
      type: String,
      required: true,
      enum: ["user", "assistant"]
    },
    content: {
      type: String,
      required: true,
      trim: true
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

messageSchema.index({ conversationId: 1, createdAt: 1 });

export type MessageDocument = {
  _id: { toString(): string };
  userId: unknown;
  conversationId: unknown;
  role: "user" | "assistant";
  content: string;
  metadata?: unknown;
  createdAt: Date;
};

export const MessageModel =
  (models.Message as Model<MessageDocument> | undefined) ??
  model<MessageDocument>("Message", messageSchema);
