import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.JWT_SECRET ??= "isolated-embedding-test-secret";
process.env.MONGODB_URI ??= "mongodb://localhost/test";
process.env.MONGODB_DATABASE ??= "test";
const { createEmbedding } = await import("./embeddings.js");
const { env } = await import("../config/index.js");
const previous = env.EMBEDDING_PROVIDER;
beforeAll(() => { env.EMBEDDING_PROVIDER = "local-hash"; });
afterAll(() => { env.EMBEDDING_PROVIDER = previous; });

describe("local lexical embeddings", () => {
  it.each(["मेरा नाम अमन है", "என் பெயர் அமன்", "నా పేరు అమన్", "আমার নাম অমন", "મારું નામ અમન"])("keeps native-script features: %s", async content => {
    const vector = (await createEmbedding(content))!;
    expect(vector).toHaveLength(384);
    expect(vector.some(value => value !== 0)).toBe(true);
    expect(vector.reduce((sum, value) => sum + value * value, 0)).toBeCloseTo(1);
  });
  it("is deterministic and normalizes equivalent accents", async () => {
    expect(await createEmbedding("café books")).toEqual(await createEmbedding("cafe\u0301 books"));
    expect(await createEmbedding("My name is Aman")).toEqual(await createEmbedding("my NAME is aman"));
  });
});
