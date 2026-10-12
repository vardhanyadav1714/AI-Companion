import { expect, it } from "vitest";
import { requestLogFields } from "./request-log.js";

it("does not log OAuth codes, verification secrets, cookies or authorization", () => {
  const value = requestLogFields({ id: "id", method: "GET", url: "/api/v1/auth/google/callback?code=secret&state=private", ip: "127.0.0.1" });
  expect(value.url).toBe("/api/v1/auth/google/callback");
  expect(JSON.stringify(value)).not.toMatch(/secret|private/);
});
