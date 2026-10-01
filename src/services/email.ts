import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";

type SendEmailCodeOptions = {
  subject?: string;
  intro?: string;
};

export async function sendEmailCode(
  email: string,
  code: string,
  logger: FastifyBaseLogger,
  options: SendEmailCodeOptions = {}
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    if (env.NODE_ENV === "production") {
      throw new Error("Resend is not configured");
    }
    logger.warn({ email }, "Resend is not configured; email code was not sent");
    return;
  }

  const subject = options.subject ?? "Your Eva confirmation code";
  const intro = options.intro ?? "Your Eva confirmation code is";

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: email,
      subject,
      text: `${intro} ${code}. It expires in 10 minutes.`,
      html: `<p>${escapeHtml(intro)} <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>`
    })
  });

  if (!response.ok) {
    const body = await response.text();
    logger.error({ statusCode: response.status, body }, "Resend email send failed");
    throw new Error("Could not send confirmation email");
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    };
    return entities[character] ?? character;
  });
}

export type PaymentSuccessEmailInput = {
  name: string;
  planId: string;
  provider: string;
  amount: number;
  currency: string;
  currentEnd: string | null;
};

export async function sendPaymentSuccessEmail(
  email: string,
  details: PaymentSuccessEmailInput
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    if (env.NODE_ENV === "production") {
      throw new Error("Resend is not configured");
    }
    return;
  }

  const providerLabel = details.provider === "google_play" ? "Google Play" : "Razorpay";
  const amountLabel =
    details.amount > 0 ? `${details.currency} ${(details.amount / 100).toFixed(2)}` : "your plan";
  const validUntil = details.currentEnd
    ? `<p style="margin:4px 0">Premium access is active through <strong>${escapeHtml(details.currentEnd.slice(0, 10))}</strong>.</p>`
    : "";

  const subject = "Eva Premium is active 💜";
  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:auto;color:#18181C">
      <h2 style="color:#8E35F2;margin-bottom:8px">Eva Premium is active 💜</h2>
      <p>Hi ${escapeHtml(details.name)},</p>
      <p>Thank you for upgrading! Your payment through ${providerLabel} was confirmed and
      <strong>Eva Premium</strong> is now active on your account.</p>
      <p style="margin:4px 0">Plan: <strong>${escapeHtml(details.planId)}</strong></p>
      <p style="margin:4px 0">Amount paid: <strong>${escapeHtml(amountLabel)}</strong></p>
      ${validUntil}
      <p>Unlimited chats, shared memory across companions, and voice notes are all unlocked.
      Eva is waiting for you. 💜</p>
      <p style="color:#8a8a94;font-size:12px;margin-top:24px">
        Payment reference: ${providerLabel} · ${escapeHtml(amountLabel)}.
        If you have any questions, just reply to this email.
      </p>
    </div>`;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: email,
      subject,
      html
    })
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Resend payment email failed (${response.status}): ${body.slice(0, 200)}`);
  }
}
