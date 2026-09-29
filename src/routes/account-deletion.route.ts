import { createHmac, randomInt } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import { env } from "../config/index.js";
import { AppError } from "../errors/app-error.js";
import { EmailCodeModel } from "../models/email-code.model.js";
import { UserModel } from "../models/user.model.js";
import { deleteAccountData } from "../services/account-deletion.js";
import { sendEmailCode } from "../services/email.js";
import { verifyGoogleIdToken } from "../services/google-auth.js";
import { issueAccountDeletionToken, verifyAccountDeletionToken } from "../services/tokens.js";
import { success } from "../utils/api-response.js";

const emailStartSchema = z.object({
  email: z.string().email()
});

const emailVerifySchema = z.object({
  email: z.string().email(),
  code: z.string().trim().min(4).max(12)
});

const googleVerifySchema = z.object({
  idToken: z.string().trim().min(20)
});

const confirmDeletionSchema = z.object({
  deletionToken: z.string().trim().min(20),
  confirmation: z.literal("DELETE")
});

type ExistingUser = {
  _id: { toString(): string };
  email: string;
  name: string;
  googleSub?: string | null;
};

export async function registerAccountDeletionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/account/delete", async (_request, reply) => renderAccountDeletionPage(reply));
  app.get("/account-deletion", async (_request, reply) => reply.redirect("/account/delete"));

  app.post("/api/v1/account-deletion/email/start", async (request) => {
    const body = emailStartSchema.parse(request.body);
    const email = body.email.trim().toLowerCase();

    // Same per-email cooldown as sign-in so deletion codes cannot be minted
    // in a burst to amortize the attempt cap.
    const latestCode = await EmailCodeModel.findOne({ email })
      .sort({ createdAt: -1 })
      .lean<{ createdAt: Date } | null>();
    if (latestCode && Date.now() - latestCode.createdAt.getTime() < 45_000) {
      throw new AppError(
        "Please wait a moment before requesting another code",
        "RATE_LIMITED",
        429
      );
    }

    const user = await findExistingUserByEmail(email);
    if (!user) {
      throw AppError.notFound("No Eva account exists for this email");
    }

    const isPlayStoreTestLogin = isPlayStoreTestEmail(email);
    const code =
      isPlayStoreTestLogin && env.PLAY_STORE_TEST_OTP
        ? env.PLAY_STORE_TEST_OTP
        : randomInt(100_000, 1_000_000).toString();

    await EmailCodeModel.updateMany(deletionCodeFilter(email), {
      $set: { consumedAt: new Date() }
    });
    await EmailCodeModel.create({
      email,
      name: user.name,
      purpose: "account_deletion",
      codeHash: hashSecret(email, code),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000)
    });

    if (isPlayStoreTestLogin) {
      request.log.info({ email }, "Created Play Store review account deletion OTP");
    } else {
      await sendEmailCode(email, code, request.log, {
        subject: "Your Eva account deletion code",
        intro: "Your Eva account deletion code is"
      });
    }

    return success({ expiresInSeconds: 10 * 60 });
  });

  app.post("/api/v1/account-deletion/email/verify", async (request) => {
    const body = emailVerifySchema.parse(request.body);
    const email = body.email.trim().toLowerCase();
    const user = await findExistingUserByEmail(email);
    if (!user) {
      throw AppError.notFound("No Eva account exists for this email");
    }

    const codeRecord = await EmailCodeModel.findOne({
      ...deletionCodeFilter(email),
      expiresAt: { $gt: new Date() }
    }).sort({ createdAt: -1 });

    if (!codeRecord) {
      throw AppError.badRequest("Deletion code expired or was not requested");
    }
    if (codeRecord.attempts >= 5) {
      throw AppError.badRequest("Too many confirmation attempts");
    }
    if (codeRecord.codeHash !== hashSecret(email, body.code)) {
      codeRecord.attempts += 1;
      await codeRecord.save();
      throw AppError.badRequest("Deletion code is incorrect");
    }

    codeRecord.consumedAt = new Date();
    await codeRecord.save();

    return success(buildDeletionSession(user));
  });

  app.post("/api/v1/account-deletion/google/verify", async (request) => {
    const body = googleVerifySchema.parse(request.body);
    const profile = await verifyGoogleIdToken(body.idToken);
    const user = await UserModel.findOne({
      $or: [{ googleSub: profile.sub }, { email: profile.email.trim().toLowerCase() }]
    }).lean<ExistingUser>();

    if (!user) {
      throw AppError.notFound("No Eva account exists for this Google account");
    }

    return success(buildDeletionSession(user));
  });

  app.post("/api/v1/account-deletion/confirm", async (request) => {
    const body = confirmDeletionSchema.parse(request.body);
    const payload = verifyAccountDeletionToken(body.deletionToken);
    const result = await deleteAccountData(payload.sub, request.log);
    return success(result);
  });
}

function renderAccountDeletionPage(reply: FastifyReply): FastifyReply {
  return reply
    .header("Cache-Control", "no-store")
    .header(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/client",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: https:",
        "connect-src 'self'",
        "frame-src https://accounts.google.com"
      ].join("; ")
    )
    .type("text/html; charset=utf-8")
    .send(accountDeletionHtml());
}

function accountDeletionHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Delete Eva Account</title>
  <script src="https://accounts.google.com/gsi/client" async defer></script>
  <style>
    :root {
      color-scheme: dark;
      --bg: #09080d;
      --panel: #17141d;
      --panel-strong: #211b28;
      --text: #fff8fb;
      --muted: #b9adb9;
      --line: rgba(255,255,255,.12);
      --pink: #ff3f9b;
      --violet: #a735ff;
      --danger: #ff5b6d;
      --ok: #43e58f;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: var(--text);
      background:
        radial-gradient(circle at 15% 15%, rgba(255,63,155,.2), transparent 34rem),
        radial-gradient(circle at 85% 8%, rgba(167,53,255,.18), transparent 30rem),
        linear-gradient(180deg, #100d15 0%, var(--bg) 48%, #060508 100%);
    }
    .shell {
      width: min(1040px, calc(100% - 32px));
      margin: 0 auto;
      padding: 48px 0;
      display: grid;
      grid-template-columns: .95fr 1.05fr;
      gap: 28px;
      align-items: start;
    }
    .hero, .panel {
      border: 1px solid var(--line);
      background: rgba(23,20,29,.82);
      box-shadow: 0 24px 80px rgba(0,0,0,.38);
      backdrop-filter: blur(18px);
      border-radius: 28px;
    }
    .hero { padding: 32px; position: sticky; top: 24px; }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 999px;
      background: rgba(255,255,255,.08);
      color: var(--muted);
      font-size: 14px;
      font-weight: 700;
    }
    .mark {
      width: 22px;
      height: 22px;
      border-radius: 8px;
      background: linear-gradient(135deg, var(--violet), var(--pink));
      display: inline-block;
    }
    h1 {
      margin: 28px 0 14px;
      font-size: clamp(38px, 7vw, 68px);
      line-height: .95;
      letter-spacing: 0;
    }
    p { color: var(--muted); line-height: 1.65; margin: 0; }
    .hero p { font-size: 17px; }
    .data-list {
      margin: 28px 0 0;
      padding: 0;
      list-style: none;
      display: grid;
      gap: 12px;
    }
    .data-list li {
      border: 1px solid var(--line);
      background: rgba(255,255,255,.055);
      border-radius: 18px;
      padding: 13px 15px;
      color: #efe7ee;
      font-weight: 650;
    }
    .panel { padding: 28px; }
    .section-title {
      margin: 0 0 8px;
      font-size: 24px;
      letter-spacing: 0;
    }
    .method-grid {
      display: grid;
      gap: 16px;
      margin-top: 22px;
    }
    .method {
      border: 1px solid var(--line);
      background: rgba(255,255,255,.045);
      border-radius: 22px;
      padding: 18px;
    }
    label {
      display: block;
      margin: 0 0 9px;
      font-weight: 800;
      color: #f8eef6;
    }
    input {
      width: 100%;
      border: 1px solid rgba(255,255,255,.18);
      background: rgba(0,0,0,.26);
      color: var(--text);
      min-height: 54px;
      border-radius: 16px;
      padding: 0 16px;
      font-size: 16px;
      outline: none;
    }
    input:focus {
      border-color: rgba(255,63,155,.7);
      box-shadow: 0 0 0 4px rgba(255,63,155,.14);
    }
    .row {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px;
      align-items: end;
    }
    button {
      border: 0;
      color: white;
      min-height: 54px;
      border-radius: 16px;
      padding: 0 18px;
      font-size: 16px;
      font-weight: 900;
      cursor: pointer;
      background: linear-gradient(135deg, var(--violet), var(--pink));
      box-shadow: 0 12px 32px rgba(255,63,155,.24);
    }
    button.secondary {
      background: rgba(255,255,255,.1);
      box-shadow: none;
    }
    button.danger {
      width: 100%;
      margin-top: 14px;
      background: linear-gradient(135deg, #ff3150, #b9001f);
      box-shadow: 0 14px 36px rgba(255,49,80,.24);
    }
    button:disabled { cursor: not-allowed; opacity: .45; box-shadow: none; }
    .code-row {
      margin-top: 14px;
      display: none;
      gap: 10px;
      grid-template-columns: 1fr auto;
    }
    .confirm {
      display: none;
      margin-top: 18px;
      border: 1px solid rgba(255,91,109,.4);
      background: rgba(255,91,109,.08);
      border-radius: 22px;
      padding: 18px;
    }
    .confirm strong { color: white; }
    .status {
      margin-top: 16px;
      padding: 13px 15px;
      border-radius: 16px;
      background: rgba(255,255,255,.07);
      color: var(--muted);
      min-height: 48px;
    }
    .status.ok { color: var(--ok); }
    .status.error { color: #ff9aa7; }
    .fine-print {
      margin-top: 18px;
      font-size: 13px;
      color: #8d818d;
    }
    #google-mount {
      display: flex;
      min-height: 44px;
      align-items: center;
      margin-top: 12px;
    }
    @media (max-width: 820px) {
      .shell { grid-template-columns: 1fr; padding: 22px 0; }
      .hero { position: static; padding: 24px; }
      .panel { padding: 20px; }
      .row, .code-row { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main class="shell">
    <section class="hero" aria-labelledby="page-title">
      <div class="brand"><span class="mark"></span> Eva: AI Girlfriend & Companion</div>
      <h1 id="page-title">Delete your Eva account</h1>
      <p>
        This page lets existing Eva users verify ownership and permanently delete their app account
        without reinstalling the Android app.
      </p>
      <ul class="data-list" aria-label="Data deleted">
        <li>Profile details such as name, email, and avatar URL</li>
        <li>Chat conversations, messages, and voice transcript text stored in Eva</li>
        <li>Companion memories stored in MongoDB and Mem0/Qdrant when configured</li>
        <li>AI content reports, OTP records, mobile auth codes, and local subscription records</li>
      </ul>
      <p class="fine-print">
        If you have an active paid subscription, cancel it from Google Play or your payment provider
        to stop future billing. This deletion removes Eva backend data controlled by the app.
      </p>
    </section>

    <section class="panel" aria-labelledby="verify-title">
      <h2 class="section-title" id="verify-title">Verify account ownership</h2>
      <p>Only an existing Eva account can be deleted. Use the same email or Google account you used in the app.</p>

      <div class="method-grid">
        <div class="method">
          <label for="email">Email OTP</label>
          <div class="row">
            <input id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com">
            <button id="send-code" type="button">Send code</button>
          </div>
          <div class="code-row" id="code-row">
            <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="Enter OTP">
            <button id="verify-code" type="button" class="secondary">Verify</button>
          </div>
        </div>

        <div class="method" id="google-section">
          <label>Google Sign-In</label>
          <p>Use Google only if this is the same Google account connected to Eva.</p>
          <div id="google-mount"></div>
        </div>
      </div>

      <div class="confirm" id="confirm-card">
        <p>
          Verified account: <strong id="verified-email"></strong>.
          Type <strong>DELETE</strong> below and confirm to permanently delete this Eva account.
        </p>
        <input id="confirmation" autocomplete="off" placeholder="Type DELETE">
        <button id="delete-account" class="danger" type="button" disabled>Delete account permanently</button>
      </div>

      <div id="status" class="status">Waiting for verification.</div>
      <p class="fine-print">
        If no account exists for the email or Google account, deletion is not allowed.
      </p>
    </section>
  </main>

  <script>
    const config = { googleClientId: ${JSON.stringify(env.GOOGLE_CLIENT_ID)} };
    let deletionToken = "";

    const statusBox = document.getElementById("status");
    const codeRow = document.getElementById("code-row");
    const confirmCard = document.getElementById("confirm-card");
    const verifiedEmail = document.getElementById("verified-email");
    const confirmationInput = document.getElementById("confirmation");
    const deleteButton = document.getElementById("delete-account");

    function setStatus(message, type) {
      statusBox.textContent = message;
      statusBox.className = "status" + (type ? " " + type : "");
    }

    async function postJson(path, body) {
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(body)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success === false) {
        throw new Error(payload.error?.message || payload.message || "Request failed");
      }
      return payload.data || payload;
    }

    function showDeletionConfirm(data) {
      deletionToken = data.deletionToken;
      verifiedEmail.textContent = data.user.email;
      confirmCard.style.display = "block";
      setStatus("Account verified. Confirm deletion below.", "ok");
      confirmationInput.focus();
    }

    document.getElementById("send-code").addEventListener("click", async () => {
      const email = document.getElementById("email").value.trim();
      if (!email) {
        setStatus("Enter the email used in Eva first.", "error");
        return;
      }
      try {
        setStatus("Checking account and sending code...");
        await postJson("/api/v1/account-deletion/email/start", { email });
        codeRow.style.display = "grid";
        setStatus("Deletion code sent. It expires in 10 minutes.", "ok");
      } catch (error) {
        setStatus(error.message || "Could not send deletion code.", "error");
      }
    });

    document.getElementById("verify-code").addEventListener("click", async () => {
      const email = document.getElementById("email").value.trim();
      const code = document.getElementById("code").value.trim();
      if (!email || !code) {
        setStatus("Enter both email and OTP code.", "error");
        return;
      }
      try {
        setStatus("Verifying deletion code...");
        const data = await postJson("/api/v1/account-deletion/email/verify", { email, code });
        showDeletionConfirm(data);
      } catch (error) {
        setStatus(error.message || "Code verification failed.", "error");
      }
    });

    confirmationInput.addEventListener("input", () => {
      deleteButton.disabled = confirmationInput.value.trim() !== "DELETE" || !deletionToken;
    });

    deleteButton.addEventListener("click", async () => {
      try {
        deleteButton.disabled = true;
        setStatus("Deleting account and associated data...");
        const data = await postJson("/api/v1/account-deletion/confirm", {
          deletionToken,
          confirmation: confirmationInput.value.trim()
        });
        setStatus("Your Eva account and associated backend data were deleted.", "ok");
        confirmCard.style.display = "none";
        deletionToken = "";
        console.info("Deletion summary", data.deleted);
      } catch (error) {
        deleteButton.disabled = false;
        setStatus(error.message || "Account deletion failed. Please try again.", "error");
      }
    });

    window.handleGoogleCredential = async (response) => {
      try {
        setStatus("Verifying Google account...");
        const data = await postJson("/api/v1/account-deletion/google/verify", {
          idToken: response.credential
        });
        showDeletionConfirm(data);
      } catch (error) {
        setStatus(error.message || "Google verification failed.", "error");
      }
    };

    function initGoogle() {
      const googleSection = document.getElementById("google-section");
      if (!config.googleClientId || !window.google?.accounts?.id) {
        googleSection.style.display = "none";
        return;
      }
      window.google.accounts.id.initialize({
        client_id: config.googleClientId,
        callback: window.handleGoogleCredential
      });
      window.google.accounts.id.renderButton(document.getElementById("google-mount"), {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        width: 320,
        text: "signin_with"
      });
    }

    window.addEventListener("load", initGoogle);
  </script>
</body>
</html>`;
}

function buildDeletionSession(user: ExistingUser) {
  return {
    deletionToken: issueAccountDeletionToken(user._id.toString()),
    expiresInSeconds: 10 * 60,
    user: {
      userId: user._id.toString(),
      email: user.email,
      name: user.name
    }
  };
}

async function findExistingUserByEmail(email: string): Promise<ExistingUser | null> {
  return UserModel.findOne({ email }).lean<ExistingUser>();
}

function deletionCodeFilter(email: string) {
  return {
    email,
    purpose: "account_deletion",
    consumedAt: { $exists: false }
  };
}

function hashSecret(scope: string, value: string): string {
  return createHmac("sha256", env.JWT_SECRET)
    .update(`${scope}:${value}`)
    .digest("hex");
}

function isPlayStoreTestEmail(email: string): boolean {
  const testEmail = env.PLAY_STORE_TEST_EMAIL?.trim().toLowerCase();
  return Boolean(
    env.PLAY_STORE_TEST_LOGIN_ENABLED &&
      testEmail &&
      env.PLAY_STORE_TEST_OTP &&
      email === testEmail
  );
}
