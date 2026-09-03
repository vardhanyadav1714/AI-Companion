import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";

import { AppError } from "../errors/app-error.js";

describe("tokens", () => {
  beforeEach(() => {
    process.env.JWT_SECRET = "test-secret-that-is-long-enough";
    process.env.MONGODB_URI = "mongodb://localhost:27017/test";
    process.env.MONGODB_DATABASE = "test";
  });

  it("rejects a correctly signed token with malformed JSON payload as 401", async () => {
    const { verifyAccessToken } = await import("./tokens.js");
    const token = signTokenPayload("not-json");

    expect(() => verifyAccessToken(token)).toThrow(AppError);
    expect(() => verifyAccessToken(token)).toThrow("Invalid auth token");
  });

  it("rejects a correctly signed token with missing required payload fields", async () => {
    const { verifyAccessToken } = await import("./tokens.js");
    const token = signTokenPayload(JSON.stringify({ sub: "user-id", tokenUse: "access" }));

    expect(() => verifyAccessToken(token)).toThrow(AppError);
    expect(() => verifyAccessToken(token)).toThrow("Invalid auth token");
  });

  it("issues and verifies short-lived account deletion tokens", async () => {
    const { issueAccountDeletionToken, verifyAccountDeletionToken, verifyAccessToken } =
      await import("./tokens.js");

    const token = issueAccountDeletionToken("user-id");

    expect(verifyAccountDeletionToken(token).sub).toBe("user-id");
    expect(() => verifyAccessToken(token)).toThrow("Access token required");
  });
});

function signTokenPayload(payload: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString(
    "base64url"
  );
  const encodedPayload = Buffer.from(payload, "utf8").toString("base64url");
  const unsigned = `${header}.${encodedPayload}`;
  const signature = createHmac("sha256", "test-secret-that-is-long-enough")
    .update(unsigned)
    .digest("base64url");
  return `${unsigned}.${signature}`;
}
