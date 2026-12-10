import * as database from "../core/database.js";
import * as security from "./security.js";

const DEFAULT_MAILSETU_BASE =
  "https://equivalent-alisa-spideyofficial777-c749c4c7.apps.mistral.run";
const DEFAULT_MAILSETU_URL = `${DEFAULT_MAILSETU_BASE}/v1/emails/send`;
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function resolveMailsetuUrl(): string {
  const raw = (
    process.env.MAILSETU_API_URL ||
    process.env.OTP_API_URL ||
    DEFAULT_MAILSETU_URL
  )
    .trim()
    .replace(/\/+$/, "");
  if (!raw) return DEFAULT_MAILSETU_URL;
  if (raw.endsWith("/v1/emails/send")) return raw;
  if (raw.endsWith("/v1/emails")) return `${raw}/send`;
  return `${raw}/v1/emails/send`;
}

async function sendViaMailsetu(
  toEmail: string,
  subject: string,
  html: string,
  text: string
): Promise<[boolean, string, string]> {
  const apiKey = (process.env.MAILSETU_API_KEY || "").trim();
  if (!apiKey) return [false, "MAILSETU_API_KEY is not set", ""];

  let sendMode = (process.env.MAILSETU_SEND_MODE || "").trim().toLowerCase();
  const smtpIdRaw = (process.env.MAILSETU_SMTP_ID || "").trim();
  const fromAddr = (process.env.MAILSETU_FROM_EMAIL || "").trim();
  const replyTo = (process.env.MAILSETU_REPLY_TO || "").trim();
  if (sendMode !== "smtp" && sendMode !== "platform") {
    sendMode = smtpIdRaw ? "smtp" : "platform";
  }

  const payload: Record<string, any> = {
    send_mode: sendMode,
    to: [toEmail],
    subject: subject.slice(0, 998),
    html,
    text,
  };
  if (sendMode === "smtp") {
    const smtpId = Number(smtpIdRaw);
    if (!smtpIdRaw || Number.isNaN(smtpId)) {
      return [false, "Valid MAILSETU_SMTP_ID is required for smtp mode", ""];
    }
    if (!fromAddr) {
      return [false, "MAILSETU_FROM_EMAIL is required for smtp mode", ""];
    }
    payload.smtp_id = smtpId;
    payload.from = fromAddr;
  } else if (fromAddr) {
    payload.from = fromAddr;
  }
  if (replyTo) payload.reply_to = replyTo;

  const apiUrl = resolveMailsetuUrl();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(apiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": CHROME_UA,
        },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      let data: Record<string, any> = {};
      try {
        data = (await r.json()) || {};
      } catch {
        // ignore non-json
      }
      if (r.ok && data.status !== "failed") {
        return [true, "", String(data.message_id || data.id || "")];
      }
      const errDetail = data.error || data.message || `HTTP ${r.status}`;
      return [false, `MailSetu HTTP ${r.status}: ${errDetail}`, ""];
    } finally {
      clearTimeout(timer);
    }
  } catch (err: any) {
    return [false, `MailSetu request failed: ${err?.message || String(err)}`, ""];
  }
}

export async function sendOtpEmail(
  email: string,
  purpose = "verify_email",
  recipientName = ""
): Promise<{
  delivered: boolean;
  error: string;
  provider: string;
  message_id: string;
  dev_otp?: string;
}> {
  const code = security.generateOtpCode();
  database.storeOtpCode(email, purpose, security.hashOtp(code), 600);

  const subject =
    purpose === "admin_login"
      ? "IPTVMine Pro — Admin Dashboard Verification OTP"
      : "IPTVMine Pro — Verify Your Email Address";
  const bodyText =
    purpose === "admin_login"
      ? `Hello ${recipientName || "Admin"},\n\nYour Admin Dashboard login OTP is: ${code}\nThis code expires in 10 minutes.`
      : `Hello ${recipientName || "User"},\n\nYour IPTVMine Pro email verification OTP is: ${code}\nThis code expires in 10 minutes.`;
  const bodyHtml = `<div style='font-family:system-ui,sans-serif;padding:24px;background:#0d1117;color:#f0f6fc;border-radius:12px;max-width:480px;'><h2 style='color:#26a69a;margin:0 0 12px;'>${subject}</h2><p>Use code: <strong>${code}</strong></p></div>`;

  const [ok, err, msgId] = await sendViaMailsetu(email, subject, bodyHtml, bodyText);
  console.log(
    `[OTP:${purpose}] to=${email} delivered=${ok}${msgId ? ` id=${msgId}` : ` err=${err} (dev_otp=${code})`}`
  );
  return {
    delivered: ok,
    error: ok ? "" : `${err} (Dev OTP: ${code})`,
    provider: "mailsetu",
    message_id: msgId,
    ...(ok ? {} : { dev_otp: code }),
  };
}
