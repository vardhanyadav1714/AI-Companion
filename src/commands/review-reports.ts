import mongoose from "mongoose";
import { env } from "../config/index.js";
import { ReportModel } from "../models/report.model.js";
import { MessageModel } from "../models/message.model.js";

async function main(): Promise<void> {
  const [action = "list", id, status, operator, note] = process.argv.slice(2);
  if (!["list", "show", "resolve"].includes(action)) throw Error("Use list, show <id>, or resolve <id> <reviewed|dismissed> <operator> <note>");
  if (action !== "list" && (!id || !/^[a-f\d]{24}$/i.test(id))) throw Error("A valid report ID is required");
  if (action === "resolve" && (!status || !["reviewed", "dismissed"].includes(status) || !operator?.trim() || operator.length > 120 || !note?.trim() || note.length > 1000)) {
    throw Error("Resolution requires a status, operator identity, and a note (up to 1000 characters)");
  }
  await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DATABASE });
  try {
    if (action === "list") {
      const filter = { $or: [{ reviewStatus: "pending" }, { reviewStatus: { $exists: false } }] };
      const reports = await ReportModel.find(filter).select("reason createdAt reviewStatus").sort({ createdAt: 1 }).limit(50).lean();
      console.log(JSON.stringify({ pending: await ReportModel.countDocuments(filter), reports }, null, 2));
    } else if (action === "show") {
      const report = await ReportModel.findById(id).lean();
      if (!report) throw Error("Report not found");
      const message = report.messageId ? await MessageModel.findOne({ _id: report.messageId, userId: report.userId, conversationId: report.conversationId, role: "assistant" }).select("content").lean() : null;
      console.log(JSON.stringify({ report, reportedReply: message?.content ?? null }, null, 2));
    } else {
      const result = await ReportModel.updateOne({ _id: id, $or: [{ reviewStatus: "pending" }, { reviewStatus: { $exists: false } }] }, {
        $set: { reviewStatus: status, reviewedAt: new Date(), reviewedBy: operator!.trim(), reviewNote: note!.trim() }
      });
      if (result.modifiedCount !== 1) throw Error("Report not found or already resolved");
      console.log(JSON.stringify({ id, status, resolved: true }));
    }
  } finally { await mongoose.disconnect(); }
}

main().catch(error => {
  // Provider errors can contain connection strings; never print the raw error.
  console.error(error instanceof Error && /^(Use |A valid|Resolution requires|Report not found)/.test(error.message) ? error.message : "Report review failed; check service connectivity and permissions.");
  process.exitCode = 1;
});
