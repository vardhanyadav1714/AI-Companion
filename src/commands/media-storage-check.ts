import { randomUUID } from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { env } from "../config/index.js";

async function check(): Promise<void> {
  if (!env.MEDIA_STORAGE_ENABLED || !env.MEDIA_S3_ENDPOINT || !env.MEDIA_S3_ACCESS_KEY_ID || !env.MEDIA_S3_SECRET_ACCESS_KEY) {
    throw new Error("MediaStorageNotConfigured");
  }
  const client = new S3Client({ endpoint: env.MEDIA_S3_ENDPOINT, region: env.MEDIA_S3_REGION, forcePathStyle: true,
    credentials: { accessKeyId: env.MEDIA_S3_ACCESS_KEY_ID, secretAccessKey: env.MEDIA_S3_SECRET_ACCESS_KEY },
    maxAttempts: 1, requestHandler: { connectionTimeout: 5000, requestTimeout: 15000 } });
  const object = { Bucket: env.MEDIA_S3_BUCKET, Key: `checks/${randomUUID()}` };
  const content = `eva-storage-check-${randomUUID()}`;
  async function confirmDeletion(): Promise<void> {
    await client.send(new DeleteObjectCommand(object));
    try {
      await client.send(new HeadObjectCommand(object));
      throw new Error("MediaDeletionNotConfirmed");
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error;
    }
    console.log("Temporary media object deletion verified");
  }
  try {
    await client.send(new PutObjectCommand({ ...object, Body: content, ContentType: "text/plain" }));
    const result = await client.send(new GetObjectCommand(object));
    if (await result.Body?.transformToString() !== content) throw new Error("MediaContentMismatch");
    console.log("Private media upload and read verified");
  } finally {
    try { await confirmDeletion(); } finally { client.destroy(); }
  }
}

check().catch(error => {
  console.error("Media storage check failed", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
});
