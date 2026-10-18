import type { FastifyInstance, FastifyRequest } from "fastify";
import mongoose from "mongoose";
import { z } from "zod";

import { AppError } from "../errors/app-error.js";
import { requireAuth } from "../middleware/auth.js";
import { ConversationModel } from "../models/conversation.model.js";
import { MessageModel } from "../models/message.model.js";
import { ReportModel, reportReasons } from "../models/report.model.js";
import { success } from "../utils/api-response.js";

const reportCreateSchema = z.object({
  conversationId: z.string().trim().optional().default(""),
  messageId: z.string().trim().optional().default(""),
  companionId: z.string().trim().min(1).max(80).optional().default("eva"),
  reason: z
    .enum(reportReasons)
    .optional()
    .default("offensive_ai_content"),
  details: z.string().trim().max(1000).optional().default("")
});

export async function registerReportRoutes(app: FastifyInstance): Promise<void> {
  app.post("/", async (request: FastifyRequest) => {
    const authed = await requireAuth(request);
    const body = reportCreateSchema.parse(request.body);
    let conversationId = parseOptionalObjectId(body.conversationId);
    const messageId = parseOptionalObjectId(body.messageId);

    if (body.conversationId && !conversationId) {
      throw AppError.badRequest("Invalid conversationId");
    }
    if (body.messageId && !messageId) {
      throw AppError.badRequest("Invalid messageId");
    }

    if (messageId) {
      const message = await MessageModel.findOne({
        _id: messageId,
        userId: authed.auth.userId,
        role: "assistant",
        ...(conversationId ? { conversationId } : {})
      }).lean();
      if (!message) throw AppError.notFound("Message not found");
      conversationId = new mongoose.Types.ObjectId(String(message.conversationId));
    }

    if (conversationId) {
      const conversation = await ConversationModel.findOne({
        _id: conversationId,
        userId: authed.auth.userId
      }).lean();
      if (!conversation) {
        throw AppError.notFound("Conversation not found");
      }
    }

    const report = await ReportModel.create({
      userId: new mongoose.Types.ObjectId(authed.auth.userId),
      ...(conversationId ? { conversationId } : {}),
      ...(messageId ? { messageId } : {}),
      companionId: body.companionId,
      reason: body.reason,
      details: body.details,
      metadata: {
        source: "authenticated-client"
      }
    });

    return success({
      id: report._id.toString(),
      status: "received"
    });
  });
}

function parseOptionalObjectId(value: string): mongoose.Types.ObjectId | null {
  if (!value) return null;
  return mongoose.Types.ObjectId.isValid(value) ? new mongoose.Types.ObjectId(value) : null;
}
