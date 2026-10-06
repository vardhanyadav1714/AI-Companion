import mongoose from "mongoose";
import { cert, initializeApp, deleteApp } from "firebase-admin/app";
import { getMessaging } from "firebase-admin/messaging";
import { z } from "zod";
import { env } from "../config/index.js";
import { DeviceTokenModel } from "../models/device-token.model.js";
import { pushErrorCode } from "../services/notifications.js";

async function check(): Promise<void> {
  const raw = env.FCM_SERVICE_ACCOUNT_B64 ? Buffer.from(env.FCM_SERVICE_ACCOUNT_B64, "base64").toString("utf8") : env.FCM_SERVICE_ACCOUNT_JSON;
  const account = z.object({ project_id: z.string().min(1), client_email: z.string().email(), private_key: z.string().min(1) }).parse(JSON.parse(raw));
  const credential = cert({ projectId: account.project_id, clientEmail: account.client_email, privateKey: account.private_key });
  await credential.getAccessToken();
  console.log(JSON.stringify({ project: account.project_id, authenticated: true }));
  const app = initializeApp({ credential }, "push-diagnostic");
  try {
    await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DATABASE });
    const devices = await DeviceTokenModel.find({ platform: "android" }).sort({ lastSeenAt: -1 }).limit(20).lean();
    if (!devices.length) {
      console.log("No Android device tokens registered; open Eva and sign in before testing delivery.");
      return;
    }
    // validate_only checks the real sender/device combination without notifying users.
    const result = await getMessaging(app).sendEach(devices.map(device => ({
      token: device.token, notification: { title: "Eva", body: "Notification configuration check" },
      data: { kind: "diagnostic" }, android: { priority: "high" as const, notification: { channelId: "eva_replies", icon: "ic_notification_eva", color: "#FF3BB4" } }
    })), true);
    console.log(JSON.stringify({ dryRun: true, checked: devices.length, accepted: result.successCount, failed: result.failureCount,
      errorCodes: [...new Set(result.responses.filter(response => !response.success).map(response => pushErrorCode(response.error)))] }));
    if (result.failureCount) process.exitCode = 1;
  } finally {
    try { await mongoose.disconnect(); } finally { await deleteApp(app); }
  }
}

check().catch(error => {
  console.error("Push configuration check failed", pushErrorCode(error));
  process.exitCode = 1;
});
