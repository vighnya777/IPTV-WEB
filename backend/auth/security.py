"""Password hashing, session helpers, owner scoping, and Admin OTP RBAC guards."""

from __future__ import annotations

import functools
import hashlib
import hmac
import os
import re
import secrets
import time
from typing import Any, Callable

from flask import jsonify, request, session

from backend.core import database

DEFAULT_ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL", "vighnya777@gmail.com").strip().lower()
DEFAULT_ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "Admin@12345")
DEFAULT_ADMIN_NAME = os.environ.get("ADMIN_NAME", "Admin")
ADMIN_OTP_SESSION_TTL = 2 * 3600  # 2 hours


def get_client_ip(req: Any = None) -> str:
    r = req or request
    for hdr in ("CF-Connecting-IP", "X-Real-IP", "X-Forwarded-For"):
        val = (r.headers.get(hdr) or "").strip()
        if val:
            return val.split(",")[0].strip()
    return (r.remote_addr or "127.0.0.1").strip()


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    derived = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000, dklen=32
    ).hex()
    return f"pbkdf2:sha256:120000${salt}${derived}"


def verify_password(password_hash: str, password: str) -> bool:
    try:
        parts = str(password_hash or "").split("$")
        if len(parts) != 3:
            return False
        algo, salt, stored_hex = parts
        m = re.search(r":(\d+)$", algo)
        iterations = int(m.group(1)) if m else 120000
        derived = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            salt.encode("utf-8"),
            iterations,
            dklen=len(bytes.fromhex(stored_hex)),
        ).hex()
        return hmac.compare_digest(derived, stored_hex)
    except Exception:
        return False


def hash_otp(code: str) -> str:
    return hashlib.sha256(str(code or "").strip().encode("utf-8")).hexdigest()


def generate_otp_code() -> str:
    return str(secrets.randbelow(900000) + 100000)


def ensure_default_admin() -> None:
    existing = database.get_user_by_email(DEFAULT_ADMIN_EMAIL)
    if not existing:
        database.create_user(
            DEFAULT_ADMIN_NAME,
            DEFAULT_ADMIN_EMAIL,
            hash_password(DEFAULT_ADMIN_PASSWORD),
            "admin",
            1,
        )
    elif existing.get("role") != "admin" or not existing.get("is_verified"):
        database.update_user_fields(
            int(existing["id"]), {"role": "admin", "is_verified": 1, "is_active": 1}
        )


def get_current_user() -> dict[str, Any] | None:
    uid = session.get("user_id")
    if not uid:
        return None
    user = database.get_user_by_id(int(uid))
    if not user or not user.get("is_active"):
        session.clear()
        return None
    return user


def is_default_admin_user(user: dict[str, Any] | None) -> bool:
    if not user:
        return False
    return (
        str(user.get("email") or "").strip().lower() == DEFAULT_ADMIN_EMAIL
        and user.get("role") == "admin"
    )


def is_admin_otp_verified() -> bool:
    user = get_current_user()
    if not is_default_admin_user(user):
        return False
    verified_at = float(session.get("admin_otp_verified_at") or 0)
    return verified_at > 0 and (time.time() - verified_at) < ADMIN_OTP_SESSION_TTL


def require_admin_otp(fn: Callable[..., Any]) -> Callable[..., Any]:
    @functools.wraps(fn)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        user = get_current_user()
        if not is_default_admin_user(user):
            return jsonify({"error": "Admin access required"}), 403
        if not is_admin_otp_verified():
            return (
                jsonify(
                    {
                        "error": "Admin OTP verification required",
                        "needs_admin_otp": True,
                    }
                ),
                401,
            )
        return fn(*args, **kwargs)

    return wrapper


def serialize_user(user: dict[str, Any] | None) -> dict[str, Any] | None:
    if not user:
        return None
    return {
        "id": user["id"],
        "name": user["name"],
        "email": user["email"],
        "role": user["role"],
        "is_verified": bool(user.get("is_verified")),
        "is_active": bool(user.get("is_active")),
        "is_default_admin": is_default_admin_user(user),
        "admin_otp_verified": is_admin_otp_verified(),
    }


def get_owner_key(req: Any = None) -> str:
    r = req or request
    uid = session.get("user_id")
    if uid:
        return f"user:{uid}"
    client_hdr = (r.headers.get("X-Client-Id") or "").strip()
    if len(client_hdr) >= 12 and re.match(r"^[a-zA-Z0-9_-]+$", client_hdr):
        return f"guest:{client_hdr[:48]}"
    gid = session.get("guest_id")
    if not gid:
        gid = secrets.token_hex(16)
        session["guest_id"] = gid
        session.permanent = True
    return f"guest:{gid}"
