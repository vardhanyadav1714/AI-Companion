import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";

export async function sendEmailCode(
  email: string,
  code: string,
  logger: FastifyBaseLogger
): Promise<void> {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    if (env.NODE_ENV === "production") {
      throw new Error("Resend is not configured");
    }
    logger.warn({ email }, "Resend is not configured; email code was not sent");
    return;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: env.RESEND_FROM_EMAIL,
      to: email,
      subject: "Your Eva confirmation code",
      text: `Your Eva confirmation code is ${code}. It expires in 10 minutes.`,
      html: `<p>Your Eva confirmation code is <strong>${code}</strong>.</p><p>It expires in 10 minutes.</p>`
    })
  });

  if (!response.ok) {
    const body = await response.text();
    logger.error({ statusCode: response.status, body }, "Resend email send failed");
    throw new Error("Could not send confirmation email");
  }
}
