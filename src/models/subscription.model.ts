import mongoose, { type Model } from "mongoose";

const { Schema, model, models } = mongoose;

export type SubscriptionStatus =
  | "created"
  | "authenticated"
  | "active"
  | "pending"
  | "halted"
  | "cancelled"
  | "completed"
  | "expired"
  | "unknown";

const subscriptionSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: "User",
      index: true
    },
    provider: {
      type: String,
      required: true,
      default: "razorpay"
    },
    providerSubscriptionId: {
      type: String,
      trim: true
    },
    planId: {
      type: String,
      required: true,
      trim: true
    },
    planName: {
      type: String,
      required: true,
      trim: true
    },
    amount: {
      type: Number,
      required: true
    },
    currency: {
      type: String,
      required: true,
      trim: true,
      default: "INR"
    },
    status: {
      type: String,
      required: true,
      trim: true,
      default: "created"
    },
    active: {
      type: Boolean,
      required: true,
      default: false
    },
    autoRenew: { type: Boolean, default: false },
    voiceCycleId: { type: String, default: null },
    cancelAtPeriodEnd: { type: Boolean, default: false },
    checkoutUrl: {
      type: String,
      trim: true,
      default: ""
    },
    currentStart: {
      type: Date
    },
    currentEnd: {
      type: Date
    },
    endedAt: {
      type: Date
    },
    lastSyncedAt: {
      type: Date
    },
    providerPayload: {
      type: Schema.Types.Mixed
    }
  },
  {
    timestamps: true
  }
);

subscriptionSchema.index({ userId: 1, updatedAt: -1 });
subscriptionSchema.index({ providerSubscriptionId: 1 }, { unique: true, sparse: true });

export type SubscriptionProvider = "razorpay" | "google_play";

export type SubscriptionDocument = {
  _id: { toString(): string };
  userId: unknown;
  provider: SubscriptionProvider;
  autoRenew?: boolean;
  voiceCycleId?: string | null;
  cancelAtPeriodEnd?: boolean;
  providerSubscriptionId?: string | null;
  planId: string;
  planName: string;
  amount: number;
  currency: string;
  status: SubscriptionStatus;
  active: boolean;
  checkoutUrl?: string | null;
  currentStart?: Date | null;
  currentEnd?: Date | null;
  endedAt?: Date | null;
  lastSyncedAt?: Date | null;
  providerPayload?: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export const SubscriptionModel =
  (models.Subscription as Model<SubscriptionDocument> | undefined) ??
  model<SubscriptionDocument>("Subscription", subscriptionSchema);
