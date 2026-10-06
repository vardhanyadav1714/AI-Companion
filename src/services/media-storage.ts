import { randomUUID } from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand, CreateBucketCommand } from "@aws-sdk/client-s3";
import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { MediaModel } from "../models/media.model.js";

let client: S3Client | undefined;
function storage(): S3Client {
  if (!env.MEDIA_STORAGE_ENABLED || !env.MEDIA_S3_ENDPOINT || !env.MEDIA_S3_ACCESS_KEY_ID || !env.MEDIA_S3_SECRET_ACCESS_KEY) {
    throw AppError.serviceUnavailable("Media storage is not configured");
  }
  return client ??= new S3Client({ endpoint: env.MEDIA_S3_ENDPOINT, region: env.MEDIA_S3_REGION, forcePathStyle: true,
    credentials: { accessKeyId: env.MEDIA_S3_ACCESS_KEY_ID, secretAccessKey: env.MEDIA_S3_SECRET_ACCESS_KEY }, maxAttempts: 2,
    requestHandler: { connectionTimeout: 5000, requestTimeout: 20000 } });
}

export async function ensureMediaBucket(): Promise<void> {
  if (!env.MEDIA_STORAGE_ENABLED) return;
  try { await storage().send(new HeadBucketCommand({ Bucket: env.MEDIA_S3_BUCKET })); }
  catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error;
    await storage().send(new CreateBucketCommand({ Bucket: env.MEDIA_S3_BUCKET }));
  }
}

export function decodeMedia(base64: string, mimeType: string): Buffer {
  if (base64.length > Math.ceil(env.MEDIA_MAX_BYTES / 3) * 4 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw AppError.badRequest("Invalid or oversized media");
  }
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.length > env.MEDIA_MAX_BYTES || bytes.toString("base64") !== base64) throw AppError.badRequest("Invalid or oversized media");
  const at = (value: string, offset = 0) => bytes.subarray(offset, offset + value.length).toString("ascii") === value;
  const valid = {
    "audio/wav": at("RIFF") && at("WAVE", 8),
    "audio/x-wav": at("RIFF") && at("WAVE", 8),
    "audio/mpeg": at("ID3") || (bytes[0] === 255 && (bytes[1]! & 224) === 224),
    "audio/mp3": at("ID3") || (bytes[0] === 255 && (bytes[1]! & 224) === 224),
    "audio/ogg": at("OggS"),
    "audio/mp4": at("ftyp", 4),
    "audio/x-m4a": at("ftyp", 4),
    "audio/webm": bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163])),
    "image/png": bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/jpeg": bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
    "image/webp": at("RIFF") && at("WEBP", 8)
  }[mimeType];
  if (!valid) throw AppError.badRequest("Unsupported media type or invalid file contents");
  return bytes;
}

export async function savePrivateMedia(userId: string, base64: string, mimeType: string) {
  const bytes = decodeMedia(base64, mimeType);
  const s3 = storage();
  const record = await MediaModel.create({ userId, key: `users/${userId}/${randomUUID()}`, mimeType, size: bytes.length });
  try {
    await s3.send(new PutObjectCommand({ Bucket: env.MEDIA_S3_BUCKET, Key: record.key, Body: bytes, ContentType: mimeType }));
    await MediaModel.updateOne({ _id: record._id }, { $set: { ready: true } });
  } catch {
    // Retain failed upload records if cleanup cannot be confirmed, so account deletion can retry.
    await deletePrivateMedia(userId, record._id.toString()).catch(() => undefined);
    throw AppError.serviceUnavailable("Could not save media. Please try again.");
  }
  return { id: record._id.toString(), mimeType, size: bytes.length, path: `/api/v1/media/${record._id}` };
}

export async function readPrivateMedia(userId: string, id: string) {
  const record = await MediaModel.findOne({ _id: id, userId, ready: true }).lean();
  if (!record) throw AppError.notFound("Media not found");
  const object = await storage().send(new GetObjectCommand({ Bucket: env.MEDIA_S3_BUCKET, Key: String(record.key) }));
  if (!object.Body) throw AppError.notFound("Media not found");
  return { stream: object.Body, mimeType: String(record.mimeType), size: Number(record.size) };
}

export async function getPrivateMediaReference(userId: string, id: string) {
  const record = await MediaModel.findOne({ _id: id, userId, ready: true }).lean();
  if (!record) throw AppError.notFound("Media not found");
  return { id: record._id.toString(), mimeType: String(record.mimeType), size: Number(record.size), path: `/api/v1/media/${record._id}` };
}

export async function deletePrivateMedia(userId: string, id: string): Promise<void> {
  const record = await MediaModel.findOne({ _id: id, userId }).lean();
  if (!record) return;
  await storage().send(new DeleteObjectCommand({ Bucket: env.MEDIA_S3_BUCKET, Key: String(record.key) }));
  await MediaModel.deleteOne({ _id: id, userId });
}

export async function deleteMediaForUser(userId: string): Promise<void> {
  for await (const record of MediaModel.find({ userId }).cursor()) await deletePrivateMedia(userId, record._id.toString());
}
