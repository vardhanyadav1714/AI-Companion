import { expect, it } from "vitest";
import { companionStories } from "./companion-stories.js";
import { buildCompanionPersonaPrompt, companionPersonas } from "./companion-personas.js";
import Fastify from "fastify";

it("keeps a distinct adult fictional biography and gallery for every preset", () => {
  expect(Object.keys(companionStories).sort()).toEqual(companionPersonas.map(value => value.id).sort());
  expect(new Set(Object.values(companionStories).map(story => story.backstory)).size).toBe(6);
  for (const persona of companionPersonas) {
    const story = companionStories[persona.id as keyof typeof companionStories];
    expect(story.age).toBeGreaterThanOrEqual(18);
    expect(story.age).toBe(persona.age);
    expect(story.city).toBe(persona.bornIn);
    expect(story.backstory.length).toBeGreaterThan(350);
    expect(story.backstory).not.toMatch(/fictional|in her backstory/i);
    expect(story.promptBackground).not.toMatch(/^Fictional backstory:/i);
    expect(buildCompanionPersonaPrompt(persona.id)).toContain("background naturally in first person");
    expect(buildCompanionPersonaPrompt(persona.id)).toContain("answer direct identity questions honestly");
    expect(persona.background).toBe(story.promptBackground);
    expect(story.galleryAsset).toBe(`gallery_${persona.id}_01`);
  }
});

it("publishes only preset profile data, not private characters or internal prompts", async () => {
  Object.assign(process.env, { JWT_SECRET: "profile-catalog-test-secret-long-enough", MONGODB_URI: "mongodb://localhost/unused_catalog_test", MONGODB_DATABASE: "unused_catalog_test" });
  const { registerCompanionRoutes } = await import("../routes/companions.route.js");
  const app = Fastify();
  await registerCompanionRoutes(app);
  try {
    const response = await app.inject({ method: "GET", url: "/catalog" });
    expect(response.statusCode).toBe(200);
    const records = response.json().data;
    expect(records).toHaveLength(6);
    expect(records.every((record: { fictional: boolean; photos: string[] }) => record.fictional && record.photos.length === 2)).toBe(true);
    expect(response.body).not.toContain("promptBackground");
    expect(response.body).not.toContain("userId");
  } finally { await app.close(); }
});
