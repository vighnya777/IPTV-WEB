"""Authenticated encryption for stream proxy tokens and opaque source references."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import struct
import zlib
from typing import Any

from backend.core import database

_CACHED_SECRET: bytes | None = None


def get_secret_key() -> bytes:
    global _CACHED_SECRET
    if _CACHED_SECRET is not None:
        return _CACHED_SECRET
    env_key = (
        os.environ.get("APP_SECRET_KEY") or os.environ.get("FLASK_SECRET_KEY") or ""
    ).strip()
    if env_key:
        _CACHED_SECRET = env_key.encode("utf-8")
        return _CACHED_SECRET
    saved = database.get_setting("app_secret_key", "") or database.get_setting(
        "flask_secret_key", ""
    )
    if not saved:
        saved = hashlib.sha256(
            f"iptvmine-pro-web:{os.getcwd()}:stream-guard-v2".encode("utf-8")
        ).hexdigest()
        database.set_setting_if_absent("app_secret_key", saved)
    _CACHED_SECRET = saved.encode("utf-8")
    return _CACHED_SECRET


def _keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    counter = 0
    while total < length:
        block = hmac.new(
            enc_key, nonce + struct.pack(">I", counter), hashlib.sha256
        ).digest()
        chunks.append(block)
        total += len(block)
        counter += 1
    return b"".join(chunks)[:length]


def _seal_obj(payload: dict[str, Any]) -> str:
    raw = zlib.compress(json.dumps(payload, separators=(",", ":")).encode("utf-8"), 6)
    secret = get_secret_key()
    enc_key = hashlib.sha256(secret + b"|stream-enc").digest()
    mac_key = hashlib.sha256(secret + b"|stream-mac").digest()
    nonce = secrets.token_bytes(12)
    ks = _keystream(enc_key, nonce, len(raw))
    ct = bytes(a ^ b for a, b in zip(raw, ks))
    tag = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:16]
    return base64.urlsafe_b64encode(nonce + ct + tag).decode("ascii").rstrip("=")


def _unseal_obj(token: str) -> dict[str, Any] | None:
    tok = (token or "").strip()
    if not tok:
        return None
    try:
        pad = "=" * ((4 - len(tok) % 4) % 4)
        blob = base64.urlsafe_b64decode(tok + pad)
        if len(blob) < 12 + 16 + 1:
            return None
        nonce, ct, tag = blob[:12], blob[12:-16], blob[-16:]
        secret = get_secret_key()
        enc_key = hashlib.sha256(secret + b"|stream-enc").digest()
        mac_key = hashlib.sha256(secret + b"|stream-mac").digest()
        expected = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()[:16]
        if not hmac.compare_digest(tag, expected):
            return None
        ks = _keystream(enc_key, nonce, len(ct))
        raw = bytes(a ^ b for a, b in zip(ct, ks))
        data = json.loads(zlib.decompress(raw).decode("utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def seal_stream(url: str, headers: dict[str, str] | None = None) -> str:
    payload: dict[str, Any] = {"u": (url or "").strip()}
    if isinstance(headers, dict):
        clean = {str(k): str(v) for k, v in headers.items() if k and v}
        if clean:
            payload["h"] = clean
    return _seal_obj(payload)


def unseal_stream(token: str) -> tuple[str, dict[str, str]] | None:
    data = _unseal_obj(token)
    if not data:
        return None
    url = str(data.get("u") or "").strip()
    if not url.lower().startswith(("http://", "https://")):
        return None
    hdrs: dict[str, str] = {}
    raw_h = data.get("h")
    if isinstance(raw_h, dict):
        hdrs = {str(k): str(v) for k, v in raw_h.items() if k and v}
    return url, hdrs


def seal_ref(value: str) -> str:
    s = str(value or "").strip()
    if not s or s.startswith(("ref:", "/api/")):
        return s
    return "ref:" + _seal_obj({"r": s})


def unseal_ref(value: str) -> str | None:
    s = str(value or "").strip()
    if not s.startswith("ref:"):
        return s
    data = _unseal_obj(s[4:])
    if not data:
        return None
    raw = data.get("r")
    return str(raw) if raw else None
