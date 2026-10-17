import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";
import { reserveSecurityBudget } from "./auth-codes.js";

type SendEmailCodeOptions = {
  subject?: string;
  intro?: string;
};

type EmailMessage = { to: string; subject: string; html: string; text?: string };

async function sendTransactionalEmail(message: EmailMessage, logger?: FastifyBaseLogger): Promise<void> {
  const brevo = env.EMAIL_PROVIDER === "brevo";
  const key = brevo ? env.BREVO_API_KEY : env.RESEND_API_KEY;
  const from = brevo ? env.BREVO_FROM_EMAIL : env.RESEND_FROM_EMAIL;
  if (!key || !from) {
    if (env.NODE_ENV === "production") throw new Error(`${env.EMAIL_PROVIDER} email is not configured`);
    logger?.warn({ provider: env.EMAIL_PROVIDER }, "Email is not configured; message was not sent");
    return;
  }

  const day = new Date().toISOString().slice(0, 10);
  await reserveSecurityBudget(`email-send:${env.EMAIL_PROVIDER}:${day}`, env.EMAIL_DAILY_SEND_LIMIT,
    new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000));
  const response = await fetch(brevo ? "https://api.brevo.com/v3/smtp/email" : "https://api.resend.com/emails", {
    method: "POST",
    headers: brevo
      ? { "api-key": key, "Content-Type": "application/json", Accept: "application/json" }
      : { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify(brevo ? {
      sender: { name: env.BREVO_FROM_NAME, email: from },
      to: [{ email: message.to }],
      subject: message.subject,
      htmlContent: message.html,
      ...(message.text ? { textContent: message.text } : {})
    } : { from, ...message })
  });

  // Provider bodies can echo recipient details or codes. Never log them or
  // retry through another provider after an ambiguous send timeout.
  if (!response.ok) {
    logger?.error({ provider: env.EMAIL_PROVIDER, statusCode: response.status }, "Email send failed");
    throw new Error(`Could not send email (${env.EMAIL_PROVIDER}, HTTP ${response.status})`);
  }
}

export async function sendEmailCode(
  email: string,
  code: string,
  logger: FastifyBaseLogger,
  options: SendEmailCodeOptions = {}
): Promise<void> {
  const subject = options.subject ?? "Your Eva confirmation code";
  const intro = options.intro ?? "Your Eva confirmation code is";

  await sendTransactionalEmail({
    to: email, subject,
    text: `${intro} ${code}. It expires in 10 minutes.`,
    html: `<p>${escapeHtml(intro)} <strong>${escapeHtml(code)}</strong>.</p><p>It expires in 10 minutes.</p>`
  }, logger);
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
      <p>Premium chats, shared memory, and voice notes are active within your plan's daily fair-use allowances.
      Eva is waiting for you. 💜</p>
      <p style="color:#8a8a94;font-size:12px;margin-top:24px">
        Payment reference: ${providerLabel} · ${escapeHtml(amountLabel)}.
        If you have any questions, just reply to this email.
      </p>
    </div>`;

  await sendTransactionalEmail({ to: email, subject, html });
}
