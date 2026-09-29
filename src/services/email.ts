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
