"""Email OTP generation and SMTP delivery service."""

from __future__ import annotations

import os
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any

from backend.auth import security
from backend.core import database


def send_otp_email(email: str, purpose: str, name: str = "") -> dict[str, Any]:
    code = security.generate_otp_code()
    database.save_otp_record(email, purpose, security.hash_otp(code), ttl_seconds=600)

    smtp_host = os.environ.get("SMTP_HOST", "").strip()
    smtp_port = int(os.environ.get("SMTP_PORT", "587") or "587")
    smtp_user = os.environ.get("SMTP_USER", "").strip()
    smtp_pass = os.environ.get("SMTP_PASS", "").strip()
    smtp_from = os.environ.get("SMTP_FROM", smtp_user or "noreply@iptvmine.local").strip()

    if not smtp_host or not smtp_user or not smtp_pass:
        print(f"[OTP:{purpose}] {email} -> {code} (SMTP not configured)")
        return {
            "delivered": False,
            "error": "SMTP is not configured on the server. Check server console for OTP.",
        }

    subject = (
        "IPTVMine Pro — Admin Verification OTP"
        if purpose == "admin_login"
        else "IPTVMine Pro — Verify Your Email"
    )
    greeting = f"Hi {name}," if name else "Hello,"
    html = (
        f"<div style='font-family:sans-serif;max-width:480px;margin:0 auto;padding:24px;'>"
        f"<h2 style='margin:0 0 12px;color:#0f172a;'>IPTVMine Pro</h2>"
        f"<p>{greeting}</p>"
        f"<p>Your 6-digit verification code is:</p>"
        f"<div style='font-size:32px;font-weight:700;letter-spacing:6px;padding:14px 20px;"
        f"background:#f1f5f9;border-radius:10px;text-align:center;color:#0f172a;'>{code}</div>"
        f"<p style='color:#64748b;font-size:13px;margin-top:16px;'>This code expires in 10 minutes.</p>"
        f"</div>"
    )

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = smtp_from
    msg["To"] = email
    msg.attach(MIMEText(f"Your IPTVMine Pro OTP code is: {code} (valid 10 minutes).", "plain"))
    msg.attach(MIMEText(html, "html"))

    try:
        if smtp_port == 465:
            with smtplib.SMTP_SSL(smtp_host, smtp_port, timeout=10) as srv:
                srv.login(smtp_user, smtp_pass)
                srv.sendmail(smtp_from, [email], msg.as_string())
        else:
            with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as srv:
                srv.starttls()
                srv.login(smtp_user, smtp_pass)
                srv.sendmail(smtp_from, [email], msg.as_string())
        return {"delivered": True, "error": ""}
    except Exception as exc:
        return {"delivered": False, "error": str(exc)}
