import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const memorySchema = new Schema(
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
    sourceMessageId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
      ref: "Message"
    },
    companionId: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    kind: {
      type: String,
      required: true,
      enum: ["preference", "identity", "emotion", "relationship", "life_event", "general"],
      default: "general"
    },
    content: {
      type: String,
      required: true,
      trim: true
    },
    importance: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
      default: 3
    },
    embedding: {
      type: [Number],
      default: undefined,
      select: false
    },
    memorySyncedAt: { type: Date },
    memorySyncAttempts: { type: Number, default: 0 },
    memoryNextAttemptAt: { type: Date },
    metadata: {
      type: Schema.Types.Mixed,
      default: {}
    }
  },
  {
    timestamps: true
  }
);

memorySchema.index({ userId: 1, companionId: 1, createdAt: -1 });
memorySchema.index({ userId: 1, companionId: 1, content: 1 }, { unique: true });

export type MemoryKind =
  | "preference"
  | "identity"
  | "emotion"
  | "relationship"
  | "life_event"
  | "general";

export type MemoryDocument = {
  _id: { toString(): string };
  userId: unknown;
  conversationId: unknown;
  sourceMessageId: unknown;
  companionId: string;
  kind: MemoryKind;
  content: string;
  importance: number;
  embedding?: number[];
  memorySyncedAt?: Date;
  memorySyncAttempts?: number;
  memoryNextAttemptAt?: Date;
  metadata?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export const MemoryModel =
  (models.Memory as Model<MemoryDocument> | undefined) ??
  model<MemoryDocument>("Memory", memorySchema);
