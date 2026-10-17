import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

const userSchema = new Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true,
      unique: true
    },
    name: {
      type: String,
      required: true,
      trim: true
    },
    preferredName: {
      type: String,
      trim: true,
      default: ""
    },
    occupation: {
      type: String,
      trim: true,
      default: ""
    },
    avatarUrl: {
      type: String,
      trim: true,
      default: ""
    },
    googleSub: {
      type: String,
      trim: true,
      index: true,
      sparse: true
    },
    emailVerifiedAt: {
      type: Date
    },
    lastProactiveAt: {
      type: Date
    },
    freeMessagesUsed: {
      type: Number,
      default: 0,
      min: 0
    },
    freeVoiceNotesUsed: { type: Number, default: 0, min: 0 },
    dateOfBirth: {
      type: Date
    },
    deletionRequestedAt: Date
  },
  {
    timestamps: true
  }
);

export type UserDocument = {
  _id: { toString(): string };
  email: string;
  name: string;
  preferredName?: string | null;
  occupation?: string | null;
  avatarUrl?: string | null;
  googleSub?: string | null;
  emailVerifiedAt?: Date | null;
  lastProactiveAt?: Date | null;
  freeMessagesUsed?: number;
  freeVoiceNotesUsed?: number;
  dateOfBirth?: Date | null;
  deletionRequestedAt?: Date | null;
};

export const UserModel =
  (models.User as Model<UserDocument> | undefined) ?? model<UserDocument>("User", userSchema);
