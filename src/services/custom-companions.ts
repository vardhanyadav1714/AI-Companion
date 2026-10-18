import { z } from "zod";
import { AppError } from "../errors/app-error.js";
import { CustomCompanionModel } from "../models/custom-companion.model.js";
import { getCompanionPersona, type CompanionPersona } from "./companion-personas.js";

export const customCompanionSchema = z.object({
  // eslint-disable-next-line no-control-regex -- Reject control characters in untrusted profile names.
  name: z.string().trim().min(1).max(40).refine(value => !/[\x00-\x1f\x7f]/.test(value)),
  age: z.number().int().min(18).max(100),
  avatarId: z.enum(["eva", "riya", "mira", "aria", "sera", "nova",
    "portrait_anaya", "portrait_meera", "portrait_zoya", "portrait_tara", "portrait_isha", "portrait_leena",
    "portrait_noor", "portrait_sana", "portrait_maya", "portrait_kiara", "portrait_aditi", "portrait_rhea"]),
  traits: z.array(z.enum(["Caring", "Playful", "Calm", "Witty", "Creative", "Confident", "Curious", "Supportive"])).min(1).max(4)
    .refine(values => new Set(values).size === values.length),
  interests: z.string().trim().max(200).default(""),
  backstory: z.string().trim().max(600).default(""),
  language: z.enum(["Automatic", "English", "Hindi", "Hinglish"]).default("Automatic"),
  conversationStyle: z.enum(["natural", "soft", "flirty", "direct", "deep"]).default("natural"),
  archived: z.boolean().optional()
}).strict();
export type CustomCompanionInput = z.infer<typeof customCompanionSchema>;
export type CustomCompanionRecord = CustomCompanionInput & { _id: { toString(): string }; userId: unknown; archived: boolean };

export function serializeCustomCompanion(record: CustomCompanionRecord) {
  return { id: `custom_${record._id.toString()}`, name: record.name, age: record.age, avatarId: record.avatarId,
    traits: record.traits, interests: record.interests, backstory: record.backstory,
    language: record.language, conversationStyle: record.conversationStyle, archived: record.archived };
}

export function customCompanionObjectId(id: string): string {
  if (!/^custom_[a-f0-9]{24}$/.test(id)) throw AppError.notFound("Companion not found");
  return id.slice(7);
}

export async function resolveCompanion(userId: string, id = "eva", allowArchived = false): Promise<CompanionPersona> {
  if (!id.startsWith("custom_")) return getCompanionPersona(id);
  const record = await CustomCompanionModel.findOne({ _id: customCompanionObjectId(id), userId,
    ...(allowArchived ? {} : { archived: false }) }).lean<CustomCompanionRecord | null>();
  if (!record) throw AppError.notFound("Companion not found or archived");
  return { ...getCompanionPersona(record.avatarId), id, name: record.name, age: record.age,
    customData: { name: record.name, age: record.age, traits: record.traits, interests: record.interests,
      backstory: record.backstory, language: record.language, conversationStyle: record.conversationStyle } };
}
