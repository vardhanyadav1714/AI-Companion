import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type * as MediaStorage from "./media-storage.js";

const mocks = vi.hoisted(() => ({ send: vi.fn(), create: vi.fn(), update: vi.fn(), find: vi.fn(), remove: vi.fn() }));
vi.mock("@aws-sdk/client-s3", () => {
  class Command { constructor(public input: unknown) {} }
  return { S3Client: class { send = mocks.send; }, PutObjectCommand: Command, GetObjectCommand: Command,
    DeleteObjectCommand: Command, HeadBucketCommand: Command, CreateBucketCommand: Command };
});
vi.mock("../models/media.model.js", () => ({ MediaModel: {
  create: mocks.create, updateOne: mocks.update, findOne: (query: unknown) => ({ lean: () => mocks.find(query) }), deleteOne: mocks.remove
} }));
let media: typeof MediaStorage;
beforeAll(async () => {
  Object.assign(process.env, { MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", JWT_SECRET: "test-secret-that-is-long-enough",
    MEDIA_STORAGE_ENABLED: "true", MEDIA_S3_ENDPOINT: "http://storage:8333", MEDIA_S3_ACCESS_KEY_ID: "test-key", MEDIA_S3_SECRET_ACCESS_KEY: "test-secret" });
  media = await import("./media-storage.js");
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.send.mockResolvedValue({});
  mocks.create.mockImplementation(async (record: unknown) => ({ ...record as object, _id: "507f1f77bcf86cd799439011" }));
});
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64");
it("validates PNG and WAV signatures", () => {
  expect(media.decodeMedia(png, "image/png").length).toBe(8);
  expect(media.decodeMedia(Buffer.from("RIFF0000WAVE").toString("base64"), "audio/wav").length).toBe(12);
});
it.each([[png, "image/svg+xml"], [png, "image/jpeg"], ["!!!", "audio/wav"], ["", "image/png"]])("rejects unsupported or spoofed content", (base64, mime) => {
  expect(() => media.decodeMedia(base64, mime)).toThrow();
});
it("rejects oversized files", () => expect(() => media.decodeMedia("A".repeat(14 * 1024 * 1024), "image/png")).toThrow());
it("stores only an opaque private key and returns an authenticated API path", async () => {
  const result = await media.savePrivateMedia("owner", png, "image/png");
  expect(mocks.send.mock.calls[0]![0].input.Key).toMatch(/^users\/owner\/[a-f0-9-]+$/);
  expect(mocks.send.mock.calls[0]![0].input.ACL).toBeUndefined();
  expect(result.path).toBe("/api/v1/media/507f1f77bcf86cd799439011");
  expect(mocks.update).toHaveBeenCalledWith({ _id: "507f1f77bcf86cd799439011" }, { $set: { ready: true } });
});
it("does not contact storage when another account requests media", async () => {
  mocks.find.mockResolvedValue(null);
  await expect(media.readPrivateMedia("other-user", "507f1f77bcf86cd799439011")).rejects.toThrow("Media not found");
  expect(mocks.find).toHaveBeenCalledWith({ _id: "507f1f77bcf86cd799439011", userId: "other-user", ready: true });
  expect(mocks.send).not.toHaveBeenCalled();
});
it("does not let another account delete media", async () => {
  mocks.find.mockResolvedValue(null);
  await media.deletePrivateMedia("other-user", "507f1f77bcf86cd799439011");
  expect(mocks.find).toHaveBeenCalledWith({ _id: "507f1f77bcf86cd799439011", userId: "other-user" });
  expect(mocks.send).not.toHaveBeenCalled();
});
it("preserves metadata when object deletion fails so cleanup can retry", async () => {
  mocks.find.mockResolvedValue({ key: "private/key" });
  mocks.send.mockRejectedValue(new Error("storage down"));
  await expect(media.deletePrivateMedia("owner", "507f1f77bcf86cd799439011")).rejects.toThrow();
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("creates a bucket only on a verified not-found response", async () => {
  mocks.send.mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } }).mockResolvedValueOnce({});
  await media.ensureMediaBucket();
  expect(mocks.send).toHaveBeenCalledTimes(2);
  mocks.send.mockReset().mockRejectedValue({ $metadata: { httpStatusCode: 403 } });
  await expect(media.ensureMediaBucket()).rejects.toBeDefined();
  expect(mocks.send).toHaveBeenCalledTimes(1);
});
