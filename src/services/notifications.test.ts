import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import type * as Notifications from "./notifications.js";
import type { AppEnv } from "../config/index.js";

const mocks = vi.hoisted(() => ({ devices: vi.fn(), remove: vi.fn(), send: vi.fn() }));
vi.mock("../models/device-token.model.js", () => ({ DeviceTokenModel: { find: () => ({ lean: mocks.devices }), deleteMany: mocks.remove } }));
vi.mock("firebase-admin/app", () => ({ cert: (value: unknown) => value, getApps: () => [], initializeApp: vi.fn() }));
vi.mock("firebase-admin/messaging", () => ({ getMessaging: () => ({ sendEach: mocks.send }) }));
let notifications: typeof Notifications;
let configuration: AppEnv;
beforeAll(async () => {
  Object.assign(process.env, { MONGODB_URI: "mongodb://localhost/test", MONGODB_DATABASE: "test", JWT_SECRET: "test-secret-that-is-long-enough" });
  notifications = await import("./notifications.js");
  configuration = (await import("../config/index.js")).env;
});
beforeEach(() => {
  vi.resetAllMocks();
  configuration.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "fixture-project", client_email: "fixture@example.invalid", private_key: "fixture-key" });
  configuration.FCM_SERVICE_ACCOUNT_B64 = "";
  mocks.devices.mockResolvedValue([{ token: "fixture-device" }]);
  mocks.send.mockResolvedValue({ successCount: 1, failureCount: 0, responses: [{ success: true }] });
});

it("reports missing Firebase credentials rather than claiming a push was sent", async () => {
  configuration.FCM_SERVICE_ACCOUNT_JSON = "";
  expect(await notifications.sendPushToUser("owner", { title: "Eva", body: "Hello" })).toMatchObject({ sent: 0, failed: 1, errorCodes: ["fcm/not-configured"] });
  expect(mocks.send).not.toHaveBeenCalled();
});
it("includes notification and data payloads for background display and chat navigation", async () => {
  await notifications.sendPushToUser("owner", { title: "Eva", body: "Hello" }, { conversationId: "conversation" });
  expect(mocks.send).toHaveBeenCalledWith([expect.objectContaining({
    notification: { title: "Eva", body: "Hello" }, data: { title: "Eva", body: "Hello", conversationId: "conversation", recipientUserId: "owner" },
    android: { priority: "high", notification: { channelId: "eva_replies", icon: "ic_notification_eva", color: "#FF3BB4" } }
  })]);
});
it("uses data-only messages only for Android builds that registered action support", async () => {
  mocks.devices.mockResolvedValue([{ token: "new-build", platform: "android", supportsNotificationActions: true }]);
  await notifications.sendPushToUser("owner", { title: "Eva", body: "Hello" });
  const payload = mocks.send.mock.calls[0]![0][0];
  expect(payload).not.toHaveProperty("notification");
  expect(payload.android).toEqual({ priority: "high" });
  expect(payload.data.recipientUserId).toBe("owner");
});
it("preserves valid tokens when Firebase rejects the payload or credentials", async () => {
  mocks.send.mockResolvedValue({ successCount: 0, failureCount: 1, responses: [{ success: false, error: { code: "messaging/invalid-argument" } }] });
  expect(await notifications.sendPushToUser("owner", { title: "Eva", body: "Hello" })).toMatchObject({ prunedTokens: 0, errorCodes: ["messaging/invalid-argument"] });
  expect(mocks.remove).not.toHaveBeenCalled();
});
it("removes only confirmed expired device tokens", async () => {
  mocks.send.mockResolvedValue({ successCount: 0, failureCount: 1, responses: [{ success: false, error: { code: "messaging/registration-token-not-registered" } }] });
  expect(await notifications.sendPushToUser("owner", { title: "Eva", body: "Hello" })).toMatchObject({ prunedTokens: 1 });
  expect(mocks.remove).toHaveBeenCalledWith({ token: { $in: ["fixture-device"] } });
});
it("does not include arbitrary provider errors or tokens in diagnostic codes", () => {
  expect(notifications.pushErrorCode({ code: "secret token or error text" })).toBe("fcm/send-failed");
});
