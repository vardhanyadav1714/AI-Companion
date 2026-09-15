import { UserModel } from "../models/user.model.js";

export type UserLike = {
  _id: { toString(): string };
  email: string;
  name: string;
  preferredName?: string | null;
  occupation?: string | null;
  avatarUrl?: string | null;
  googleSub?: string | null;
  dateOfBirth?: Date | null;
};

export type SerializedUser = {
  userId: string;
  name: string;
  email: string;
  preferredName?: string;
  occupation?: string;
  avatarUrl?: string;
};

export function serializeUser(user: UserLike): SerializedUser {
  return {
    userId: user._id.toString(),
    name: user.name,
    email: user.email,
    ...(user.preferredName ? { preferredName: user.preferredName } : {}),
    ...(user.occupation ? { occupation: user.occupation } : {}),
    ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
    ...(user.dateOfBirth ? { dateOfBirth: user.dateOfBirth.toISOString() } : {})
  };
}

export function ageFromDate(dateOfBirth: Date, now = new Date()): number {
  let age = now.getFullYear() - dateOfBirth.getFullYear();
  const monthDiff = now.getMonth() - dateOfBirth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dateOfBirth.getDate())) {
    age -= 1;
  }
  return age;
}

export async function findOrCreateEmailUser(email: string, name?: string): Promise<UserLike> {
  const cleanEmail = email.trim().toLowerCase();
  const displayName = name?.trim() || fallbackName(cleanEmail);
  const user = await UserModel.findOneAndUpdate(
    { email: cleanEmail },
    {
      $setOnInsert: {
        email: cleanEmail,
        name: displayName
      },
      $set: {
        emailVerifiedAt: new Date()
      }
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true
    }
  );
  if (!user) throw new Error("User could not be created");
  return user.toObject() as UserLike;
}

export async function findOrCreateGoogleUser(input: {
  email: string;
  name: string;
  avatarUrl?: string;
  googleSub: string;
}): Promise<UserLike> {
  const cleanEmail = input.email.trim().toLowerCase();
  const user = await UserModel.findOneAndUpdate(
    { email: cleanEmail },
    {
      $setOnInsert: {
        email: cleanEmail,
        name: input.name || fallbackName(cleanEmail)
      },
      $set: {
        googleSub: input.googleSub,
        avatarUrl: input.avatarUrl ?? "",
        emailVerifiedAt: new Date()
      }
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true
    }
  );
  if (!user) throw new Error("User could not be created");
  return user.toObject() as UserLike;
}

function fallbackName(email: string): string {
  const name = email.split("@")[0] ?? "Eva User";
  return name.charAt(0).toUpperCase() + name.slice(1);
}
