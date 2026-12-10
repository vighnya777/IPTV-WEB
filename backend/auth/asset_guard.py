"""Short-lived signed JS bundle tokens and protected client JS assembly."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from pathlib import Path
from typing import Any

from backend.auth.stream_guard import get_secret_key

TOKEN_TTL = 300  # 5 minutes
ROOT_DIR = Path(__file__).resolve().parent.parent.parent
JS_PARTS_DIR = ROOT_DIR / "backend" / "assets" / "js"
JS_PART_FILES = [
    "01_core_nav.js",
    "02_movies_detail.js",
    "03_player_library.js",
    "04_auth_admin_legal.js",
]

_CACHED_BUNDLE: tuple[float, str] | None = None


def _sign_payload(payload: str) -> str:
    mac_key = hashlib.sha256(get_secret_key() + b"|js-asset").digest()
    digest = hmac.new(mac_key, payload.encode("ascii"), hashlib.sha256).digest()[:16]
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def issue_js_token() -> str:
    exp = int(time.time() + TOKEN_TTL)
    nonce = base64.urlsafe_b64encode(secrets.token_bytes(12)).decode("ascii").rstrip("=")
    payload = f"{exp}.{nonce}"
    return f"{payload}.{_sign_payload(payload)}"


def consume_js_token(req: Any, token: str) -> bool:
    dest = str(req.headers.get("Sec-Fetch-Dest", "")).lower()
    if dest and dest not in ("script", "empty"):
        return False
    parts = str(token or "").strip().split(".")
    if len(parts) != 3:
        return False
    exp_str, nonce, sig = parts
    if not exp_str.isdigit() or not nonce or not sig:
        return False
    if time.time() > int(exp_str):
        return False
    expected = _sign_payload(f"{exp_str}.{nonce}")
    return hmac.compare_digest(sig, expected)


def get_protected_js() -> str:
    global _CACHED_BUNDLE
    paths = [JS_PARTS_DIR / f for f in JS_PART_FILES]
    mtime = max(p.stat().st_mtime for p in paths)
    if _CACHED_BUNDLE and _CACHED_BUNDLE[0] == mtime:
        return _CACHED_BUNDLE[1]
    raw = "\n".join(p.read_text(encoding="utf-8") for p in paths)
    lines = [
        line.strip()
        for line in raw.splitlines()
        if line.strip() and not line.strip().startswith("//")
    ]
    body = "\n".join(lines)
    _CACHED_BUNDLE = (mtime, body)
    return body
