import mongoose from "mongoose";

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true, ref: "User" },
  preferredName: { type: String, default: "" },
  occupation: { type: String, default: "" },
  dateOfBirth: Date,
  onboardingCompletedAt: Date,
  memorySyncedAt: Date,
  memorySyncAttempts: { type: Number, default: 0 },
  memoryNextAttemptAt: Date
}, { timestamps: true, collection: "user_profile_metadata" });

type Profile = mongoose.InferSchemaType<typeof schema>;
export const UserProfileModel = (mongoose.models.UserProfileMetadata as mongoose.Model<Profile> | undefined) ??
  mongoose.model<Profile>("UserProfileMetadata", schema);
