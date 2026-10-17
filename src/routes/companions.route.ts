import type { FastifyInstance } from "fastify";
import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { CustomCompanionModel } from "../models/custom-companion.model.js";
import { customCompanionSchema, customCompanionObjectId, serializeCustomCompanion, type CustomCompanionRecord } from "../services/custom-companions.js";
import { success } from "../utils/api-response.js";
import { ensureAdultUser } from "../services/message-quota.js";
import { companionPersonas } from "../services/companion-personas.js";
import { companionStories } from "../services/companion-stories.js";

export async function registerCompanionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/catalog", async () => success(companionPersonas.map(persona => {
    const story = companionStories[persona.id as keyof typeof companionStories];
    return { id: persona.id, name: persona.name, fictional: true, age: story.age, city: story.city,
      title: story.title, backstory: story.backstory, interests: story.interests,
      photos: [`/images/companions/models/model_${persona.id}_real_v3.png`, `/images/companions/galleries/${story.galleryAsset}.webp`] };
  })));
  app.get("/", async request => {
    const { auth } = await requireAuth(request);
    const records = await CustomCompanionModel.find({ userId: auth.userId }).sort({ createdAt: 1 }).lean<CustomCompanionRecord[]>();
    return success(records.map(serializeCustomCompanion));
  });
  app.post("/", async request => {
    const { auth } = await requireAuth(request);
    await ensureAdultUser(auth.userId);
    const body = customCompanionSchema.omit({ archived: true }).parse(request.body);
    for (let slot = 0; slot < 10; slot++) {
      try {
        const record = await CustomCompanionModel.create({ ...body, slot, userId: auth.userId, archived: false });
        return success(serializeCustomCompanion(record.toObject() as CustomCompanionRecord));
      } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error;
      }
    }
    throw AppError.badRequest("You can save up to 10 private companions. Edit or restore an existing companion.");
  });
  app.patch("/:companionId", async request => {
    const { auth } = await requireAuth(request);
    await ensureAdultUser(auth.userId);
    const id = customCompanionObjectId((request.params as { companionId: string }).companionId);
    const body = customCompanionSchema.parse(request.body);
    const record = await CustomCompanionModel.findOneAndUpdate({ _id: id, userId: auth.userId }, { $set: body }, { new: true })
      .lean<CustomCompanionRecord | null>();
    if (!record) throw AppError.notFound("Companion not found");
    return success(serializeCustomCompanion(record));
  });
}
