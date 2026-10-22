import Fastify from "fastify";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), update: vi.fn(), user: vi.fn(), read: vi.fn(), memory: vi.fn() }));
vi.mock("../middleware/auth.js", () => ({ requireAuth: mocks.auth }));
vi.mock("../models/user-profile.model.js", () => ({ UserProfileModel: {
  updateOne: mocks.update, findOne: vi.fn(() => ({ select: () => ({ lean: mocks.read }) }))
} }));
vi.mock("../models/user.model.js", () => ({ UserModel: { findByIdAndUpdate: mocks.user } }));
vi.mock("../services/companion-memory.js", () => ({ syncProfileMemory: mocks.memory }));
beforeAll(async () => {
  process.env.JWT_SECRET = "test-secret-that-is-long-enough";
  process.env.MONGODB_URI = "mongodb://localhost:27017/test";
  process.env.MONGODB_DATABASE = "test";
  // Load the city dataset and route dependencies before individual test timers.
  const server = await app();
  await server.ready();
  await server.close();
}, 30_000);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({ auth: { userId: "account-a", user: { name: "Test" } } });
  mocks.user.mockResolvedValue({ _id: "account-a", name: "Test", email: "test@example.com", dateOfBirth: new Date("2000-01-01") });
  mocks.read.mockResolvedValue(null);
});
async function app() {
  const server = Fastify();
  const { registerErrorHandler } = await import("../middleware/error-handler.js");
  const { registerProfileRoutes } = await import("./profile.route.js");
  const { registerPlaceRoutes } = await import("./places.route.js");
  registerErrorHandler(server);
  await server.register(registerProfileRoutes, { prefix: "/profile" });
  await server.register(registerPlaceRoutes, { prefix: "/places" });
  return server;
}
it("resolves the city server-side and saves the confirmed state for the authenticated account", async () => {
  const { searchPlaces } = await import("../services/places.js");
  const city = searchPlaces("Meerut")[0]!;
  const server = await app();
  try {
    const response = await server.inject({ method: "PUT", url: "/profile", payload: { currentPlaceId: city.id, useLocationForBilling: true, preferredName: "Test" } });
    expect(response.statusCode).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith({ userId: "account-a" }, expect.objectContaining({ $set: expect.objectContaining({
      currentLocation: expect.objectContaining({ city: "Meerut", countryCode: "IN" }), billingAdministrativeArea: "UTTAR PRADESH", billingCountryCode: "IN"
    }) }), { upsert: true });
    expect(mocks.memory).toHaveBeenCalledWith("account-a");
  } finally { await server.close(); }
});
it("does not overwrite billing details when the user opts out", async () => {
  const { searchPlaces } = await import("../services/places.js");
  const server = await app();
  try {
    const response = await server.inject({ method: "PUT", url: "/profile", payload: { currentPlaceId: searchPlaces("Meerut")[0]!.id, useLocationForBilling: false } });
    expect(response.statusCode).toBe(200);
    expect(mocks.update.mock.calls[0]![1].$set).not.toHaveProperty("billingAdministrativeArea");
  } finally { await server.close(); }
});
it("rejects unknown IDs and international places marked for Indian billing before writes", async () => {
  const { searchPlaces } = await import("../services/places.js");
  const server = await app();
  try {
    for (const id of ["999999999999", searchPlaces("London").find(place => place.countryCode === "GB")!.id]) {
      const response = await server.inject({ method: "PUT", url: "/profile", payload: { currentPlaceId: id, useLocationForBilling: true } });
      expect(response.statusCode).toBe(400);
    }
    expect(mocks.user).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  } finally { await server.close(); }
});
it("reads only the signed-in account billing address and accepts no arbitrary account override", async () => {
  const server = await app();
  try {
    expect((await server.inject({ method: "GET", url: "/profile/billing-address" })).json().data.billingAdministrativeArea).toBeNull();
    const response = await server.inject({ method: "PUT", url: "/profile/billing-address", payload: { userId: "account-b", billingCountryCode: "IN", billingAdministrativeArea: "DELHI" } });
    expect(response.statusCode).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  } finally { await server.close(); }
});
it("requires authentication and bounds city query input", async () => {
  const server = await app();
  try {
    expect((await server.inject("/places?q=m")).statusCode).toBe(400);
    expect((await server.inject("/places?q=Meerut")).json().data.places[0].city).toBe("Meerut");
    const { AppError } = await import("../errors/app-error.js");
    mocks.auth.mockRejectedValueOnce(new AppError("Sign in", "AUTHENTICATION_REQUIRED", 401));
    expect((await server.inject("/places?q=Meerut")).statusCode).toBe(401);
  } finally { await server.close(); }
});
