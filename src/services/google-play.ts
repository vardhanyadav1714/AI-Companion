import { createSign } from "node:crypto";

import { env } from "../config/index.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ANDROIDPUBLISHER_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const SUBSCRIPTION_V2_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

const ACTIVE_PLAY_STATES = new Set([
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD"
]);

type ServiceAccountLike = {
  client_email?: string;
  private_key?: string;
};

export type GooglePlayHealth = {
  configured: boolean;
  packageName: string;
  productIds: string[];
};

export type PlaySubscriptionVerification = {
  active: boolean;
  state: string;
  productId: string;
  expiryTime: Date | null;
  autoRenewing: boolean;
  raw: unknown;
};

export function getGooglePlayHealth(): GooglePlayHealth {
  return {
    configured: Boolean(parseServiceAccount()),
    packageName: env.GOOGLE_PLAY_PACKAGE_NAME,
    productIds: allowedProductIds()
  };
}

export function isAllowedPlayProduct(productId: string): boolean {
  return allowedProductIds().includes(productId);
}

function allowedProductIds(): string[] {
  return env.GOOGLE_PLAY_PRODUCT_IDS.split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

/**
 * Verifies a Google Play subscription purchase token against the Play
 * Developer API. Throws when Google reports the token as unknown/invalid.
 */
export async function verifyPlaySubscription(
  purchaseToken: string,
  productId: string
): Promise<PlaySubscriptionVerification> {
  const packageName = env.GOOGLE_PLAY_PACKAGE_NAME;
  const url = `${SUBSCRIPTION_V2_BASE}/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;

  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${await getAccessToken()}`,
      Accept: "application/json"
    }
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Google Play verification failed (${response.status}): ${body.slice(0, 300)}`
    );
  }

  const raw = (await response.json()) as PlaySubscriptionV2;
  const lineItem = raw.lineItems?.find((item) => item.productId === productId) ?? raw.lineItems?.[0];
  const state = raw.subscriptionState ?? "UNKNOWN";

  return {
    active: ACTIVE_PLAY_STATES.has(state),
    state,
    productId: lineItem?.productId ?? productId,
    expiryTime: lineItem?.expiryTime ? new Date(lineItem.expiryTime) : null,
    autoRenewing: Boolean(lineItem?.autoRenewingPlan?.autoRenewEnabled),
    raw
  };
}

type PlaySubscriptionV2 = {
  subscriptionState?: string;
  lineItems?: Array<{
    productId?: string;
    expiryTime?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
  }>;
};

async function getAccessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.token;
  }

  const serviceAccount = parseServiceAccount();
  if (!serviceAccount) {
    throw new Error("Google Play service account is not configured");
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const assertion = signJwtRs256(
    { alg: "RS256", typ: "JWT" },
    {
      iss: serviceAccount.client_email,
      scope: ANDROIDPUBLISHER_SCOPE,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600
    },
    serviceAccount.private_key ?? ""
  );

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Google OAuth token request failed (${response.status}): ${body.slice(0, 300)}`);
  }

  const payload = (await response.json()) as { access_token?: string; expires_in?: number };
  if (!payload.access_token) {
    throw new Error("Google OAuth token response missing access_token");
  }

  cachedToken = {
    token: payload.access_token,
    expiresAt: Date.now() + (payload.expires_in ?? 3600) * 1000
  };
  return cachedToken.token;
}

let cachedToken: { token: string; expiresAt: number } | null = null;

function signJwtRs256(
  header: Record<string, unknown>,
  claims: Record<string, unknown>,
  privateKey: string
): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  const unsigned = `${encode(header)}.${encode(claims)}`;
  const signature = createSign("RSA-SHA256")
    .update(unsigned)
    .end()
    .sign(privateKey.replace(/\\n/g, "\n"))
    .toString("base64url");
  return `${unsigned}.${signature}`;
}

function parseServiceAccount(): ServiceAccountLike | null {
  const raw = env.GOOGLE_PLAY_SERVICE_ACCOUNT_B64
    ? Buffer.from(env.GOOGLE_PLAY_SERVICE_ACCOUNT_B64, "base64").toString("utf8")
    : env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;

  if (!raw.trim()) return null;

  try {
    const parsed = JSON.parse(raw) as ServiceAccountLike;
    if (!parsed.client_email || !parsed.private_key) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
