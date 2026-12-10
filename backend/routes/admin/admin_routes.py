"""Admin OTP verification, overview stats, user management, visitor logs, and audit logs."""

from __future__ import annotations

import json
import time

from flask import Blueprint, jsonify, request, session

from backend.auth import otp_service, security
from backend.core import database

bp = Blueprint("admin", __name__)


@bp.route("/api/admin/request-otp", methods=["POST"])
def api_admin_request_otp():
    user = security.get_current_user()
    if not security.is_default_admin_user(user) or not user:
        return (
            jsonify(
                {
                    "error": "Only the default administrator account can access the Admin Dashboard."
                }
            ),
            403,
        )
    ip = security.get_client_ip()
    otp_res = otp_service.send_otp_email(
        security.DEFAULT_ADMIN_EMAIL, "admin_login", str(user.get("name") or "")
    )
    database.add_audit_log(
        user["email"],
        "ADMIN_OTP_REQUESTED",
        user["email"],
        ip,
        f"delivered={otp_res['delivered']}",
    )
    return jsonify(
        {
            "sent": True,
            "email": security.DEFAULT_ADMIN_EMAIL,
            "otp_delivered": otp_res["delivered"],
            "otp_warning": "" if otp_res["delivered"] else otp_res["error"],
        }
    )


@bp.route("/api/admin/verify-otp", methods=["POST"])
def api_admin_verify_otp():
    user = security.get_current_user()
    if not security.is_default_admin_user(user) or not user:
        return jsonify({"error": "Admin access required."}), 403
    data = request.get_json(silent=True) or {}
    code = str(data.get("otp") or data.get("code") or "").strip()
    if not code:
        return jsonify({"error": "Enter the 6-digit Admin OTP."}), 400

    ok, msg = database.verify_otp_record(
        security.DEFAULT_ADMIN_EMAIL, "admin_login", security.hash_otp(code)
    )
    ip = security.get_client_ip()
    if not ok:
        database.add_audit_log(user["email"], "ADMIN_OTP_FAILED", user["email"], ip, msg)
        return jsonify({"error": msg}), 400

    session["admin_otp_verified_at"] = time.time()
    database.add_audit_log(
        user["email"], "ADMIN_LOGIN_VERIFIED", user["email"], ip, "Admin dashboard unlocked"
    )
    return jsonify({"verified": True, "user": security.serialize_user(user)})


@bp.route("/api/admin/overview")
@security.require_admin_otp
def api_admin_overview():
    stats = database.get_admin_overview_stats()
    stats["active_providers"] = len(database.list_providers(None, True))
    stats["installed_extensions"] = len(database.get_installed_extensions())
    return jsonify({"stats": stats, "admin_email": security.DEFAULT_ADMIN_EMAIL})


@bp.route("/api/admin/users")
@security.require_admin_otp
def api_admin_users():
    q = str(request.args.get("q") or "").strip()
    return jsonify({"users": database.list_users(q)})


@bp.route("/api/admin/users/<int:user_id>", methods=["PATCH", "DELETE"])
@security.require_admin_otp
def api_admin_user_item(user_id: int):
    actor = security.get_current_user()
    target = database.get_user_by_id(user_id)
    if not target:
        return jsonify({"error": "User not found"}), 404

    is_primary = str(target.get("email") or "").lower() == security.DEFAULT_ADMIN_EMAIL
    ip = security.get_client_ip()

    if request.method == "DELETE":
        if is_primary:
            return jsonify({"error": "Cannot delete the default administrator account."}), 400
        ok = database.delete_user(user_id)
        database.add_audit_log(
            actor["email"] if actor else "",
            "ADMIN_DELETE_USER",
            target["email"],
            ip,
            f"user_id={user_id}",
        )
        return jsonify({"deleted": ok})

    data = request.get_json(silent=True) or {}
    updates = {}
    if "is_active" in data:
        if is_primary and not data["is_active"]:
            return jsonify({"error": "Cannot suspend the default administrator account."}), 400
        updates["is_active"] = 1 if data["is_active"] else 0
    if "is_verified" in data:
        updates["is_verified"] = 1 if data["is_verified"] else 0
    if "role" in data and data["role"] in ("user", "admin"):
        if is_primary and data["role"] != "admin":
            return jsonify({"error": "Cannot demote the default administrator account."}), 400
        updates["role"] = data["role"]

    updated = database.update_user_fields(user_id, updates)
    database.add_audit_log(
        actor["email"] if actor else "",
        "ADMIN_UPDATE_USER",
        target["email"],
        ip,
        json.dumps(updates),
    )
    return jsonify({"user": security.serialize_user(updated)})


@bp.route("/api/admin/logs", methods=["GET", "DELETE"])
@security.require_admin_otp
def api_admin_logs():
    if request.method == "DELETE":
        actor = security.get_current_user()
        database.clear_visitor_logs()
        database.add_audit_log(
            actor["email"] if actor else "",
            "ADMIN_CLEAR_VISITOR_LOGS",
            "visitor_logs",
            security.get_client_ip(),
            "",
        )
        return jsonify({"cleared": True})
    q = str(request.args.get("q") or "").strip()
    return jsonify({"logs": database.list_visitor_logs(q, 250)})


@bp.route("/api/admin/audit")
@security.require_admin_otp
def api_admin_audit():
    return jsonify({"audit": database.list_audit_logs(200)})
