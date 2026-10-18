import { beforeAll, expect, it } from "vitest";
import type * as VoicePolicy from "./voice-policy.js";
let policy: typeof VoicePolicy;
beforeAll(async () => {
  process.env.JWT_SECRET = "voice-policy-test-secret-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";
  policy = await import("./voice-policy.js");
});
function wav(seconds: number): Buffer {
  const dataLength = Math.floor(seconds * 8000 * 2);
  const bytes = Buffer.alloc(44 + dataLength);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34); bytes.write("data", 36); bytes.writeUInt32LE(dataLength, 40);
  return bytes;
}
it("measures duration from a real PCM audio file", async () => {
  await expect(policy.validateVoiceDuration(wav(2.2), "audio/wav")).resolves.toBe(3);
});
it("rejects recordings longer than the server cap", async () => {
  await expect(policy.validateVoiceDuration(wav(65), "audio/wav")).rejects.toThrow("60 seconds");
});
it("rejects unreadable or empty audio", async () => {
  await expect(policy.validateVoiceDuration(Buffer.from("not-a-recording"), "audio/mp4")).rejects.toThrow();
  await expect(policy.validateVoiceDuration(wav(0), "audio/wav")).rejects.toThrow();
});
