import { Buffer } from "node:buffer";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { fairUsePolicy } from "./fair-use.js";
import type { UserDocument } from "../models/user.model.js";

export type PremiumPlan = {
  planId: string;
  name: string;
  amount: number;
  formattedAmount: string;
  currency: string;
  interval: "monthly";
  totalCount: number;
  fairUse: ReturnType<typeof fairUsePolicy>;
};

export type RazorpaySubscription = {
  id: string;
  plan_id: string;
  status?: string | null;
  short_url?: string | null;
  current_start?: number | null;
  current_end?: number | null;
  ended_at?: number | null;
  created_at?: number | null;
  [key: string]: unknown;
};

export function getPremiumPlan(): PremiumPlan {
  const amount = env.RAZORPAY_SUBSCRIPTION_AMOUNT;
  return {
    planId: env.RAZORPAY_SUBSCRIPTION_PLAN_ID,
    name: env.RAZORPAY_SUBSCRIPTION_PLAN_NAME,
    amount,
    formattedAmount: formatCurrency(amount, env.RAZORPAY_SUBSCRIPTION_CURRENCY),
    currency: env.RAZORPAY_SUBSCRIPTION_CURRENCY,
    interval: "monthly",
    totalCount: env.RAZORPAY_SUBSCRIPTION_TOTAL_COUNT,
    fairUse: fairUsePolicy(true)
  };
}

export function isPremiumStatus(status: string): boolean {
  return status === "active";
}

export async function validateRazorpayPlan(): Promise<void> {
  const expected = getPremiumPlan();
  const remote = await razorpayRequest<{ id: string; period: string; interval: number; item?: { amount: number; currency: string; active?: boolean } }>("GET", `/plans/${encodeURIComponent(expected.planId)}`);
  if (remote.id !== expected.planId || remote.period !== expected.interval || remote.interval !== 1 || remote.item?.amount !== expected.amount || remote.item?.currency !== expected.currency || remote.item?.active === false) {
    throw AppError.serviceUnavailable("The payment plan does not match the advertised price. Checkout is unavailable.");
  }
}

export function isReusableCheckoutStatus(status: string): boolean {
  return status === "created" || status === "pending" || status === "halted";
}

export async function createRazorpaySubscription(
  userId: string,
  user: UserDocument
): Promise<RazorpaySubscription> {
  const plan = getPremiumPlan();
  return razorpayRequest<RazorpaySubscription>("POST", "/subscriptions", {
    plan_id: plan.planId,
    total_count: plan.totalCount,
    quantity: 1,
    customer_notify: true,
    notes: {
      app: "ai-companion",
      userId,
      email: user.email
    }
  });
}

export async function fetchRazorpaySubscription(subscriptionId: string): Promise<RazorpaySubscription> {
  return razorpayRequest<RazorpaySubscription>("GET", `/subscriptions/${subscriptionId}`);
}

export function dateFromUnixSeconds(value: unknown): Date | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return new Date(value * 1000);
}

function formatCurrency(amountInSubunits: number, currency: string): string {
  const majorAmount = amountInSubunits / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency,
    maximumFractionDigits: 0
  }).format(majorAmount);
}

async function razorpayRequest<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<T> {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw AppError.serviceUnavailable("Razorpay subscription keys are not configured");
  }
  if (!env.RAZORPAY_SUBSCRIPTION_PLAN_ID) {
    throw AppError.serviceUnavailable("Razorpay subscription plan id is not configured");
  }

  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64")}`,
      "Content-Type": "application/json"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw AppError.serviceUnavailable("Razorpay subscription request failed", {
      reason: "RAZORPAY_PROVIDER_HTTP_ERROR",
      upstreamStatus: response.status
    });
  }
  const text = await response.text();
  const data = text ? parseJson(text) : {};
  return data as T;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}
