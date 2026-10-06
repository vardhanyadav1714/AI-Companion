import mongoose from "mongoose";
import { env } from "../config/index.js";
import { MessageModel } from "../models/message.model.js";
import { MediaModel } from "../models/media.model.js";
import { getPrivateMediaReference, readPrivateMedia, savePrivateMedia, deletePrivateMedia } from "../services/media-storage.js";
import { serializeMessage, type MessageLike } from "../utils/message-response.js";

async function check(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DATABASE });
  try {
    if (process.argv.includes("--fixture")) await checkFixture();
    const total = await MessageModel.countDocuments({ "metadata.media.id": { $exists: true } });
    const messages = await MessageModel.find({ "metadata.media.id": { $exists: true } }).sort({ createdAt: -1 }).limit(100)
      .lean<(MessageLike & { userId: mongoose.Types.ObjectId })[]>();
    let verified = 0;
    for (const message of messages) {
      const reference = message.metadata?.media;
      if (!reference || reference.path !== `/api/v1/media/${reference.id}`) throw new Error("InvalidStoredMediaPath");
      const owned = await getPrivateMediaReference(message.userId.toString(), reference.id);
      if (owned.mimeType !== reference.mimeType || owned.size !== reference.size || serializeMessage(message).media?.path !== owned.path) throw new Error("MediaReferenceMismatch");
      verified++;
    }
    const ready = await MediaModel.countDocuments({ ready: true });
    console.log(JSON.stringify({ storedMediaRecords: ready, messagesWithMedia: total, verifiedRecentReferences: verified }));
    const latest = messages[0];
    if (latest?.metadata?.media) {
      const media = await readPrivateMedia(latest.userId.toString(), latest.metadata.media.id);
      const bytes = await media.stream.transformToByteArray();
      if (bytes.length !== media.size) throw new Error("StoredMediaSizeMismatch");
      console.log("Latest stored message media reloaded successfully");
    } else console.log("No persisted chat media yet; send a new voice message to verify a real conversation reference.");
  } finally { await mongoose.disconnect(); }
}

async function checkFixture(): Promise<void> {
  // No real account or conversation is used; cleanup targets only these newly generated IDs.
  const userId = new mongoose.Types.ObjectId().toString();
  const conversationId = new mongoose.Types.ObjectId();
  const bytes = Buffer.alloc(46);
  bytes.write("RIFF"); bytes.writeUInt32LE(38, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(2, 40);
  const reference = await savePrivateMedia(userId, bytes.toString("base64"), "audio/wav");
  let messageId: string | undefined;
  try {
    const message = await MessageModel.create({ userId, conversationId, role: "user", content: "Isolated storage verification fixture", metadata: { kind: "voice", media: reference } });
    messageId = message._id.toString();
    const stored = await MessageModel.findOne({ _id: messageId, userId }).lean<MessageLike>();
    if (!stored || stored.metadata?.media?.path !== reference.path || serializeMessage(stored).media?.path !== reference.path) throw new Error("MongoMediaPathMismatch");
    const file = await readPrivateMedia(userId, reference.id);
    if (!Buffer.from(await file.stream.transformToByteArray()).equals(bytes)) throw new Error("ReloadedMediaMismatch");
    console.log("Isolated MongoDB message path persistence and SeaweedFS reload verified");
  } finally {
    try {
      if (messageId) await MessageModel.deleteOne({ _id: messageId, userId });
    } finally { await deletePrivateMedia(userId, reference.id); }
  }
  console.log("Isolated verification records and file removed");
}

check().catch(error => {
  console.error("Media reference check failed", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
});
