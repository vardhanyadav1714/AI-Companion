import type { Messaging } from "firebase-admin/messaging";

import { env } from "../config/index.js";
import { DeviceTokenModel } from "../models/device-token.model.js";

export type FcmHealth = {
  configured: boolean;
  projectId: string;
};

export type PushSendResult = {
  sent: number;
  failed: number;
  prunedTokens: number;
  errorCodes?: string[];
};

type ServiceAccountLike = {
  project_id?: string;
  client_email?: string;
  private_key?: string;
};

let messagingPromise: Promise<Messaging | null> | null = null;

export function getFcmHealth(): FcmHealth {
  const serviceAccount = parseServiceAccount();
  return {
    configured: Boolean(serviceAccount),
    projectId: serviceAccount?.project_id ?? ""
  };
}


export async function sendPushToUser(
  userId: string,
  notification: { title: string; body: string },
  data: Record<string, string> = {}
): Promise<PushSendResult> {
  const devices = await DeviceTokenModel.find({ userId }).lean();
  if (devices.length === 0) {
    return { sent: 0, failed: 0, prunedTokens: 0 };
  }

  const messaging = await getMessaging();
  if (!messaging) {
    return { sent: 0, failed: devices.length, prunedTokens: 0, errorCodes: ["fcm/not-configured"] };
  }

  const payloadData: Record<string, string> = {
    ...data,
    recipientUserId: userId,
    title: notification.title,
    body: notification.body
  };

  const response = await messaging.sendEach(
    devices.map((device) => ({
      token: device.token,
      ...(device.supportsNotificationActions && device.platform === "android" ? {} : { notification }),
      data: payloadData,
      android: { priority: "high" as const, ...(device.supportsNotificationActions && device.platform === "android" ? {} : {
        notification: { channelId: "eva_replies", icon: "ic_notification_eva", color: "#FF3BB4" }
      }) }
    }))
  );

  const prunedTokens = devices
    .filter((_, index) => {
      const result = response.responses[index];
      return !result?.success && isUnregisteredTokenError(result?.error);
    })
    .map((device) => device.token);

  if (prunedTokens.length > 0) {
    await DeviceTokenModel.deleteMany({ token: { $in: prunedTokens } });
  }

  return {
    sent: response.successCount,
    failed: response.failureCount,
    prunedTokens: prunedTokens.length,
    errorCodes: [...new Set(response.responses.filter(result => !result.success).map(result => pushErrorCode(result.error)))]
  };
}

async function getMessaging(): Promise<Messaging | null> {
  const serviceAccount = parseServiceAccount();
  if (!serviceAccount) return null;

  messagingPromise ??= (async () => {
    const { cert, getApps, initializeApp } = await import("firebase-admin/app");
    const { getMessaging } = await import("firebase-admin/messaging");

    if (getApps().length === 0) {
      initializeApp({
        credential: cert({
          projectId: serviceAccount.project_id,
          clientEmail: serviceAccount.client_email,
          privateKey: serviceAccount.private_key
        })
      });
    }
    return getMessaging();
  })().catch((error) => {
    messagingPromise = null;
    throw error;
  });

  return messagingPromise;
}

function parseServiceAccount(): ServiceAccountLike | null {
  const raw = env.FCM_SERVICE_ACCOUNT_B64
    ? Buffer.from(env.FCM_SERVICE_ACCOUNT_B64, "base64").toString("utf8")
    : env.FCM_SERVICE_ACCOUNT_JSON;

  if (!raw.trim()) return null;

  try {
    const parsed = JSON.parse(raw) as ServiceAccountLike;
    if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isUnregisteredTokenError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code ?? "";
  return (
    code === "messaging/registration-token-not-registered" ||
    code === "messaging/invalid-registration-token"
  );
}

export function pushErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^(messaging|app)\/[a-z-]+$/.test(code) ? code : "fcm/send-failed";
}
