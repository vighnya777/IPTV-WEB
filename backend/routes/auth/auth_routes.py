"""User registration, email OTP verification, login, and logout routes."""

from __future__ import annotations

import re
import time

from flask import Blueprint, jsonify, request, session

from backend.analytics import visitor_tracker
from backend.auth import otp_service, security
from backend.core import database

bp = Blueprint("auth", __name__)
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


@bp.route("/api/auth/me")
def api_auth_me():
    user = security.get_current_user()
    return jsonify({"user": security.serialize_user(user)})


@bp.route("/api/auth/register", methods=["POST"])
def api_auth_register():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name") or "").strip()
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")

    if len(name) < 2:
        return (
            jsonify({"error": "Please enter your full name (at least 2 characters)."}),
            400,
        )
    if not EMAIL_RE.match(email):
        return jsonify({"error": "Please enter a valid email address."}), 400
    if len(password) < 6:
        return jsonify({"error": "Password must be at least 6 characters."}), 400

    existing = database.get_user_by_email(email)
    if existing:
        if existing.get("is_verified"):
            return (
                jsonify(
                    {
                        "error": "An account with this email already exists. Please log in."
                    }
                ),
                409,
            )
        database.update_user_fields(
            int(existing["id"]),
            {"name": name, "password_hash": security.hash_password(password)},
        )
    else:
        database.create_user(name, email, security.hash_password(password), "user", 0)

    ip = security.get_client_ip()
    otp_res = otp_service.send_otp_email(email, "verify_email", name)
    database.add_audit_log(
        email, "USER_REGISTER", email, ip, f"OTP delivered={otp_res['delivered']}"
    )
    return (
        jsonify(
            {
                "registered": True,
                "needs_verification": True,
                "email": email,
                "otp_delivered": otp_res["delivered"],
                "otp_warning": "" if otp_res["delivered"] else otp_res["error"],
            }
        ),
        201,
    )


@bp.route("/api/auth/verify-otp", methods=["POST"])
def api_auth_verify_otp():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    code = str(data.get("otp") or data.get("code") or "").strip()
    if not email or not code:
        return jsonify({"error": "Email and 6-digit OTP are required."}), 400

    ok, msg = database.verify_otp_record(email, "verify_email", security.hash_otp(code))
    ip = security.get_client_ip()
    if not ok:
        database.add_audit_log(email, "VERIFY_OTP_FAILED", email, ip, msg)
        return jsonify({"error": msg}), 400

    user = database.get_user_by_email(email)
    if not user:
        return jsonify({"error": "Account not found."}), 404

    geo = visitor_tracker.lookup_ip_geo(ip)
    loc = visitor_tracker.format_location(geo)
    updated = database.update_user_fields(
        int(user["id"]),
        {
            "is_verified": 1,
            "last_ip": ip,
            "last_location": loc,
            "last_login_at": time.time(),
        },
    )

    session["user_id"] = user["id"]
    session["user_email"] = user["email"]
    session.pop("admin_otp_verified_at", None)
    session.permanent = True
    database.add_audit_log(email, "EMAIL_VERIFIED", email, ip, f"Location: {loc}")
    return jsonify({"verified": True, "user": security.serialize_user(updated)})


@bp.route("/api/auth/resend-otp", methods=["POST"])
def api_auth_resend_otp():
    email = str((request.get_json(silent=True) or {}).get("email") or "").strip().lower()
    user = database.get_user_by_email(email)
    if not user:
        return jsonify({"error": "No account found with that email."}), 404
    if user.get("is_verified"):
        return (
            jsonify({"error": "This email is already verified. Please log in."}),
            400,
        )

    otp_res = otp_service.send_otp_email(email, "verify_email", str(user.get("name") or ""))
    database.add_audit_log(
        email,
        "OTP_RESENT",
        email,
        security.get_client_ip(),
        f"delivered={otp_res['delivered']}",
    )
    return jsonify(
        {
            "sent": True,
            "otp_delivered": otp_res["delivered"],
            "otp_warning": "" if otp_res["delivered"] else otp_res["error"],
        }
    )


@bp.route("/api/auth/login", methods=["POST"])
def api_auth_login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    ip = security.get_client_ip()

    user = database.get_user_by_email(email)
    if not user or not security.verify_password(str(user.get("password_hash") or ""), password):
        database.add_audit_log(email, "LOGIN_FAILED", email, ip, "Invalid credentials")
        return jsonify({"error": "Invalid email or password."}), 401
    if not user.get("is_active"):
        database.add_audit_log(email, "LOGIN_BLOCKED", email, ip, "Account suspended")
        return (
            jsonify({"error": "This account has been suspended by an administrator."}),
            403,
        )
    if not user.get("is_verified"):
        otp_res = otp_service.send_otp_email(email, "verify_email", str(user.get("name") or ""))
        return (
            jsonify(
                {
                    "error": "Email not verified yet. A new OTP has been sent to your email.",
                    "needs_verification": True,
                    "email": email,
                    "otp_delivered": otp_res["delivered"],
                }
            ),
            403,
        )

    geo = visitor_tracker.lookup_ip_geo(ip)
    loc = visitor_tracker.format_location(geo)
    updated = database.update_user_fields(
        int(user["id"]),
        {"last_ip": ip, "last_location": loc, "last_login_at": time.time()},
    )
    session["user_id"] = user["id"]
    session["user_email"] = user["email"]
    session.pop("admin_otp_verified_at", None)
    session.permanent = True
    database.add_audit_log(email, "USER_LOGIN", email, ip, f"Location: {loc}")
    return jsonify({"logged_in": True, "user": security.serialize_user(updated)})


@bp.route("/api/auth/logout", methods=["POST"])
def api_auth_logout():
    email = str(session.get("user_email") or "")
    if email:
        database.add_audit_log(email, "USER_LOGOUT", email, security.get_client_ip(), "")
    session.clear()
    return jsonify({"logged_out": True})
