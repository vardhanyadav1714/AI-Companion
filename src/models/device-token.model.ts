import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const deviceTokenSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
      ref: "User"
    },
    token: {
      type: String,
      required: true,
      trim: true,
      unique: true
    },
    platform: {
      type: String,
      required: true,
      default: "android",
      trim: true
    },
    lastSeenAt: {
      type: Date,
      required: true,
      default: Date.now
    }
  },
  {
    timestamps: true
  }
);

deviceTokenSchema.index({ userId: 1, updatedAt: -1 });

export type DeviceTokenDocument = {
  _id: { toString(): string };
  userId: unknown;
  token: string;
  platform: string;
  lastSeenAt: Date;
};

export const DeviceTokenModel =
  (models.DeviceToken as Model<DeviceTokenDocument> | undefined) ??
  model<DeviceTokenDocument>("DeviceToken", deviceTokenSchema);
