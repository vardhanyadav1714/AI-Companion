import type { FastifyInstance } from "fastify";

import { registerAccountDeletionRoutes } from "./account-deletion.route.js";
import { registerAuthRoutes } from "./auth.route.js";
import { registerConversationRoutes } from "./conversations.route.js";
import { registerCompanionRoutes } from "./companions.route.js";
import { registerDeviceRoutes } from "./devices.route.js";
import { registerHealthRoutes } from "./health.route.js";
import { registerProfileRoutes } from "./profile.route.js";
import { registerPlaceRoutes } from "./places.route.js";
import { registerReportRoutes } from "./reports.route.js";
import { registerSubscriptionRoutes } from "./subscriptions.route.js";
import { registerVoiceRoutes } from "./voice.route.js";
import { registerMediaRoutes } from "./media.route.js";
import { registerPaymentConfirmationRoutes } from "./payment-confirmation.route.js";

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  await app.register(registerAccountDeletionRoutes);
  await app.register(registerHealthRoutes, { prefix: "/api/v1" });
  await app.register(registerAuthRoutes, { prefix: "/api/v1/auth" });
  await app.register(registerProfileRoutes, { prefix: "/api/v1/profile" });
  await app.register(registerPlaceRoutes, { prefix: "/api/v1/places" });
  await app.register(registerConversationRoutes, { prefix: "/api/v1/conversations" });
  await app.register(registerCompanionRoutes, { prefix: "/api/v1/companions" });
  await app.register(registerDeviceRoutes, { prefix: "/api/v1/devices" });
  await app.register(registerVoiceRoutes, { prefix: "/api/v1/voice" });
  await app.register(registerMediaRoutes, { prefix: "/api/v1/media" });
  await app.register(registerSubscriptionRoutes, { prefix: "/api/v1/subscriptions" });
  await app.register(registerReportRoutes, { prefix: "/api/v1/reports" });
  await app.register(registerPaymentConfirmationRoutes);
}
