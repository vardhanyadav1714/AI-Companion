import { expect, it } from "vitest";
import { serializeMessage } from "./message-response.js";

it.each(["audio/mpeg", "image/png"])("returns a canonical private path for saved %s messages", mimeType => {
  const id = "507f1f77bcf86cd799439011";
  const result = serializeMessage({ _id: id, role: "user", content: "hello", createdAt: new Date(0),
    metadata: { kind: "voice", media: { id, mimeType, size: 12, path: "https://untrusted.example/file" } } });
  expect(result.media).toEqual({ id, mimeType, size: 12, path: `/api/v1/media/${id}` });
});
it("keeps legacy text-only messages readable without fabricating audio", () => {
  expect(serializeMessage({ _id: "old", role: "assistant", content: "hello", createdAt: new Date(0) })).not.toHaveProperty("media");
});
