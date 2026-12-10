"""SQLite persistence layer for IPTVMine Pro (Python Flask backend)."""

from __future__ import annotations

import hmac
import json
import os
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = ROOT_DIR / ".data"
DB_PATH = Path(os.environ.get("IPTVMINE_DB_PATH", str(DATA_DIR / "iptvmine.db")))

_LOCK = threading.RLock()

DEFAULT_SETTINGS: dict[str, str] = {
    "theme": "amoled",
    "tv_mode": "auto",
    "dns_mode": "cloudflare",
    "custom_doh_url": "",
    "selected_vega_provider": "",
    "selected_extension": "",
}

INTERNAL_SETTING_KEYS: frozenset[str] = frozenset({"app_secret_key", "flask_secret_key"})


def _connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def _rows(cursor: sqlite3.Cursor) -> list[dict[str, Any]]:
    return [dict(r) for r in cursor.fetchall()]


def init_db() -> None:
    with _LOCK, _connect() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user',
                is_verified INTEGER NOT NULL DEFAULT 0,
                is_active INTEGER NOT NULL DEFAULT 1,
                last_ip TEXT DEFAULT '',
                last_location TEXT DEFAULT '',
                last_login_at REAL DEFAULT 0,
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS otp_codes (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT NOT NULL,
                purpose TEXT NOT NULL,
                code_hash TEXT NOT NULL,
                expires_at REAL NOT NULL,
                used INTEGER NOT NULL DEFAULT 0,
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                actor TEXT NOT NULL,
                action TEXT NOT NULL,
                target TEXT DEFAULT '',
                ip TEXT DEFAULT '',
                details TEXT DEFAULT '',
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS visitor_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ip TEXT NOT NULL,
                location TEXT DEFAULT '',
                path TEXT NOT NULL,
                method TEXT NOT NULL,
                status_code INTEGER NOT NULL,
                user_agent TEXT DEFAULT '',
                user_email TEXT DEFAULT '',
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS providers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_key TEXT NOT NULL DEFAULT 'global',
                name TEXT NOT NULL,
                url TEXT NOT NULL,
                type TEXT NOT NULL DEFAULT 'VEGA',
                user_agent TEXT DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS extensions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_key TEXT NOT NULL DEFAULT 'global',
                value TEXT NOT NULL,
                display_name TEXT DEFAULT '',
                installed INTEGER NOT NULL DEFAULT 1,
                updated_at REAL NOT NULL,
                UNIQUE(owner_key, value)
            );

            CREATE TABLE IF NOT EXISTS settings (
                owner_key TEXT NOT NULL DEFAULT 'global',
                key TEXT NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (owner_key, key)
            );

            CREATE TABLE IF NOT EXISTS channel_favorites (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_key TEXT NOT NULL DEFAULT 'global',
                url TEXT NOT NULL,
                name TEXT DEFAULT '',
                logo TEXT DEFAULT '',
                group_name TEXT DEFAULT '',
                provider TEXT DEFAULT '',
                position INTEGER NOT NULL DEFAULT 0,
                created_at REAL NOT NULL,
                UNIQUE(owner_key, url)
            );

            CREATE TABLE IF NOT EXISTS custom_groups (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_key TEXT NOT NULL DEFAULT 'global',
                name TEXT NOT NULL,
                created_at REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS custom_group_channels (
                group_id INTEGER NOT NULL,
                url TEXT NOT NULL,
                channel_json TEXT NOT NULL,
                PRIMARY KEY (group_id, url),
                FOREIGN KEY (group_id) REFERENCES custom_groups(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS hidden_channels (
                owner_key TEXT NOT NULL DEFAULT 'global',
                url TEXT NOT NULL,
                name TEXT DEFAULT '',
                created_at REAL NOT NULL,
                PRIMARY KEY (owner_key, url)
            );

            CREATE TABLE IF NOT EXISTS watch_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_key TEXT NOT NULL DEFAULT 'global',
                item_key TEXT NOT NULL,
                title TEXT NOT NULL,
                subtitle TEXT DEFAULT '',
                poster TEXT DEFAULT '',
                stream_url TEXT DEFAULT '',
                media_type TEXT DEFAULT 'movie',
                provider_url TEXT DEFAULT '',
                scraper_value TEXT DEFAULT '',
                meta_link TEXT DEFAULT '',
                position_sec REAL DEFAULT 0,
                duration_sec REAL DEFAULT 0,
                updated_at REAL NOT NULL,
                UNIQUE(owner_key, item_key)
            );

            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_key TEXT NOT NULL DEFAULT 'global',
                item_key TEXT NOT NULL,
                title TEXT NOT NULL,
                poster TEXT DEFAULT '',
                media_type TEXT DEFAULT 'movie',
                provider_url TEXT DEFAULT '',
                scraper_value TEXT DEFAULT '',
                meta_link TEXT DEFAULT '',
                created_at REAL NOT NULL,
                UNIQUE(owner_key, item_key)
            );
            """
        )
        try:
            conn.execute("ALTER TABLE otp_codes ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0")
        except sqlite3.OperationalError:
            pass


# ── Settings ────────────────────────────────────────────────────────────────

def get_setting(key: str, default: str = "", owner_key: str = "global") -> str:
    with _LOCK, _connect() as conn:
        row = conn.execute(
            "SELECT value FROM settings WHERE owner_key = ? AND key = ?",
            (owner_key, key),
        ).fetchone()
        if row:
            return str(row["value"])
        if owner_key != "global":
            g_row = conn.execute(
                "SELECT value FROM settings WHERE owner_key = 'global' AND key = ?",
                (key,),
            ).fetchone()
            if g_row:
                return str(g_row["value"])
    return default


def set_setting(key: str, value: str, owner_key: str = "global") -> None:
    with _LOCK, _connect() as conn:
        conn.execute(
            "INSERT INTO settings(owner_key, key, value) VALUES(?, ?, ?) "
            "ON CONFLICT(owner_key, key) DO UPDATE SET value = excluded.value",
            (owner_key, key, str(value)),
        )


def set_setting_if_absent(key: str, value: str, owner_key: str = "global") -> None:
    with _LOCK, _connect() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO settings(owner_key, key, value) VALUES(?, ?, ?)",
            (owner_key, key, str(value)),
        )


def get_all_settings(owner_key: str = "global") -> dict[str, str]:
    out = dict(DEFAULT_SETTINGS)
    with _LOCK, _connect() as conn:
        for ok in ("global", owner_key):
            for row in conn.execute(
                "SELECT key, value FROM settings WHERE owner_key = ?", (ok,)
            ).fetchall():
                if row["key"] not in INTERNAL_SETTING_KEYS:
                    out[row["key"]] = row["value"]
    return out


# ── Users & Auth ────────────────────────────────────────────────────────────

def create_user(
    name: str,
    email: str,
    password_hash: str,
    role: str = "user",
    is_verified: int = 0,
) -> dict[str, Any]:
    now = time.time()
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "INSERT INTO users(name, email, password_hash, role, is_verified, is_active, created_at) "
            "VALUES(?, ?, ?, ?, ?, 1, ?)",
            (name, email.lower().strip(), password_hash, role, int(is_verified), now),
        )
        uid = cur.lastrowid
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
        return dict(row) if row else {}


def get_user_by_email(email: str) -> dict[str, Any] | None:
    with _LOCK, _connect() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE LOWER(email) = LOWER(?)",
            (email.strip(),),
        ).fetchone()
        return dict(row) if row else None


def get_user_by_id(user_id: int) -> dict[str, Any] | None:
    with _LOCK, _connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
        return dict(row) if row else None


def update_user_fields(user_id: int, updates: dict[str, Any]) -> dict[str, Any] | None:
    allowed = {
        "name",
        "password_hash",
        "role",
        "is_verified",
        "is_active",
        "last_ip",
        "last_location",
        "last_login_at",
    }
    clean = {k: v for k, v in updates.items() if k in allowed}
    if not clean:
        return get_user_by_id(user_id)
    cols = ", ".join(f"{k} = ?" for k in clean)
    vals = list(clean.values()) + [int(user_id)]
    with _LOCK, _connect() as conn:
        conn.execute(f"UPDATE users SET {cols} WHERE id = ?", vals)
        row = conn.execute("SELECT * FROM users WHERE id = ?", (int(user_id),)).fetchone()
        return dict(row) if row else None


def list_users(query: str = "") -> list[dict[str, Any]]:
    q = f"%{query.strip().lower()}%"
    with _LOCK, _connect() as conn:
        if query.strip():
            cur = conn.execute(
                "SELECT id, name, email, role, is_verified, is_active, last_ip, last_location, "
                "last_login_at, created_at FROM users "
                "WHERE LOWER(name) LIKE ? OR LOWER(email) LIKE ? ORDER BY id DESC",
                (q, q),
            )
        else:
            cur = conn.execute(
                "SELECT id, name, email, role, is_verified, is_active, last_ip, last_location, "
                "last_login_at, created_at FROM users ORDER BY id DESC"
            )
        return _rows(cur)


def delete_user(user_id: int) -> bool:
    with _LOCK, _connect() as conn:
        cur = conn.execute("DELETE FROM users WHERE id = ?", (int(user_id),))
        return cur.rowcount > 0


# ── OTP Records ─────────────────────────────────────────────────────────────

def save_otp_record(
    email: str, purpose: str, code_hash: str, ttl_seconds: int = 600
) -> None:
    now = time.time()
    with _LOCK, _connect() as conn:
        conn.execute(
            "UPDATE otp_codes SET used = 1 WHERE LOWER(email) = LOWER(?) AND purpose = ? AND used = 0",
            (email.strip(), purpose),
        )
        conn.execute(
            "INSERT INTO otp_codes(email, purpose, code_hash, expires_at, used, created_at) "
            "VALUES(?, ?, ?, ?, 0, ?)",
            (email.strip().lower(), purpose, code_hash, now + ttl_seconds, now),
        )


def verify_otp_record(email: str, purpose: str, code_hash: str) -> tuple[bool, str]:
    now = time.time()
    with _LOCK, _connect() as conn:
        row = conn.execute(
            "SELECT * FROM otp_codes WHERE LOWER(email) = LOWER(?) AND purpose = ? AND used = 0 "
            "ORDER BY id DESC LIMIT 1",
            (email.strip(), purpose),
        ).fetchone()
        if not row:
            return False, "No active OTP found. Please request a new code."
        if now > float(row["expires_at"]):
            conn.execute("UPDATE otp_codes SET used = 1 WHERE id = ?", (row["id"],))
            return False, "OTP code has expired. Please request a new code."
        if not hmac.compare_digest(str(row["code_hash"]), str(code_hash)):
            attempts = int(row["attempts"] or 0) + 1
            if attempts >= 5:
                conn.execute(
                    "UPDATE otp_codes SET attempts = ?, used = 1 WHERE id = ?",
                    (attempts, row["id"]),
                )
                return False, "Too many invalid OTP attempts. Please request a new code."
            conn.execute(
                "UPDATE otp_codes SET attempts = ? WHERE id = ?",
                (attempts, row["id"]),
            )
            return False, "Invalid OTP code. Please check and try again."
        conn.execute("UPDATE otp_codes SET used = 1 WHERE id = ?", (row["id"],))
        return True, "Verified"


# ── Audit & Visitor Logs ────────────────────────────────────────────────────

def add_audit_log(
    actor: str, action: str, target: str = "", ip: str = "", details: str = ""
) -> None:
    with _LOCK, _connect() as conn:
        conn.execute(
            "INSERT INTO audit_logs(actor, action, target, ip, details, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?)",
            (actor, action, target, ip, details, time.time()),
        )


def list_audit_logs(limit: int = 200) -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?", (int(limit),)
        )
        return _rows(cur)


def add_visitor_log(
    ip: str,
    location: str,
    path: str,
    method: str,
    status_code: int,
    user_agent: str = "",
    user_email: str = "",
) -> None:
    with _LOCK, _connect() as conn:
        conn.execute(
            "INSERT INTO visitor_logs(ip, location, path, method, status_code, user_agent, user_email, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
            (ip, location, path, method, int(status_code), user_agent, user_email, time.time()),
        )


def list_visitor_logs(query: str = "", limit: int = 250) -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        if query.strip():
            q = f"%{query.strip().lower()}%"
            cur = conn.execute(
                "SELECT * FROM visitor_logs WHERE LOWER(ip) LIKE ? OR LOWER(path) LIKE ? "
                "OR LOWER(location) LIKE ? OR LOWER(user_email) LIKE ? ORDER BY id DESC LIMIT ?",
                (q, q, q, q, int(limit)),
            )
        else:
            cur = conn.execute(
                "SELECT * FROM visitor_logs ORDER BY id DESC LIMIT ?", (int(limit),)
            )
        return _rows(cur)


def clear_visitor_logs() -> None:
    with _LOCK, _connect() as conn:
        conn.execute("DELETE FROM visitor_logs")


def get_admin_overview_stats() -> dict[str, Any]:
    with _LOCK, _connect() as conn:
        total_users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        verified_users = conn.execute(
            "SELECT COUNT(*) FROM users WHERE is_verified = 1"
        ).fetchone()[0]
        active_users = conn.execute(
            "SELECT COUNT(*) FROM users WHERE is_active = 1"
        ).fetchone()[0]
        total_visits = conn.execute("SELECT COUNT(*) FROM visitor_logs").fetchone()[0]
        unique_ips = conn.execute(
            "SELECT COUNT(DISTINCT ip) FROM visitor_logs"
        ).fetchone()[0]
        total_audits = conn.execute("SELECT COUNT(*) FROM audit_logs").fetchone()[0]
    return {
        "total_users": total_users,
        "verified_users": verified_users,
        "active_users": active_users,
        "total_visits": total_visits,
        "unique_ips": unique_ips,
        "total_audits": total_audits,
    }


# ── Providers & Extensions ──────────────────────────────────────────────────

def list_providers(
    ptype: str | None = None,
    enabled_only: bool = False,
    owner_key: str | None = None,
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if owner_key:
        clauses.append("owner_key = ?")
        params.append(owner_key)
    if ptype:
        clauses.append("UPPER(type) = UPPER(?)")
        params.append(ptype)
    if enabled_only:
        clauses.append("enabled = 1")
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    with _LOCK, _connect() as conn:
        cur = conn.execute(f"SELECT * FROM providers {where} ORDER BY id DESC", params)
        rows = _rows(cur)
        for r in rows:
            r["enabled"] = bool(r.get("enabled", 1))
        return rows


def add_provider(
    name: str,
    url: str,
    ptype: str = "VEGA",
    user_agent: str = "",
    owner_key: str = "global",
) -> dict[str, Any]:
    now = time.time()
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "INSERT INTO providers(owner_key, name, url, type, user_agent, enabled, created_at) "
            "VALUES(?, ?, ?, ?, ?, 1, ?)",
            (owner_key, name, url, ptype.upper(), user_agent, now),
        )
        row = conn.execute(
            "SELECT * FROM providers WHERE id = ?", (cur.lastrowid,)
        ).fetchone()
        out = dict(row) if row else {}
        out["enabled"] = bool(out.get("enabled", 1))
        return out


def update_provider(
    provider_id: int, updates: dict[str, Any], owner_key: str = "global"
) -> dict[str, Any] | None:
    allowed = {"name", "url", "type", "user_agent", "enabled"}
    clean: dict[str, Any] = {}
    for k, v in updates.items():
        if k in allowed:
            clean[k] = int(bool(v)) if k == "enabled" else str(v)
    if not clean:
        return None
    cols = ", ".join(f"{k} = ?" for k in clean)
    vals = list(clean.values()) + [int(provider_id), owner_key]
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            f"UPDATE providers SET {cols} WHERE id = ? AND owner_key = ?", vals
        )
        if cur.rowcount == 0:
            return None
        row = conn.execute(
            "SELECT * FROM providers WHERE id = ?", (int(provider_id),)
        ).fetchone()
        out = dict(row) if row else None
        if out:
            out["enabled"] = bool(out.get("enabled", 1))
        return out


def delete_provider(provider_id: int, owner_key: str = "global") -> bool:
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "DELETE FROM providers WHERE id = ? AND owner_key = ?",
            (int(provider_id), owner_key),
        )
        return cur.rowcount > 0


def set_extension_installed(
    value: str,
    installed: bool = True,
    display_name: str = "",
    owner_key: str = "global",
) -> None:
    with _LOCK, _connect() as conn:
        conn.execute(
            "INSERT INTO extensions(owner_key, value, display_name, installed, updated_at) "
            "VALUES(?, ?, ?, ?, ?) "
            "ON CONFLICT(owner_key, value) DO UPDATE SET "
            "installed = excluded.installed, display_name = COALESCE(NULLIF(excluded.display_name, ''), display_name), "
            "updated_at = excluded.updated_at",
            (owner_key, value, display_name, 1 if installed else 0, time.time()),
        )


def get_installed_extensions(owner_key: str | None = None) -> list[str]:
    with _LOCK, _connect() as conn:
        if owner_key:
            cur = conn.execute(
                "SELECT value FROM extensions WHERE owner_key = ? AND installed = 1 ORDER BY value ASC",
                (owner_key,),
            )
        else:
            cur = conn.execute(
                "SELECT DISTINCT value FROM extensions WHERE installed = 1 ORDER BY value ASC"
            )
        return [str(r["value"]) for r in cur.fetchall()]


# ── Live Channels: Favorites, Custom Groups, Hidden ─────────────────────────

def list_channel_favorites(owner_key: str = "global") -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "SELECT id, url, name, logo, group_name AS 'group', provider, position, created_at "
            "FROM channel_favorites WHERE owner_key = ? ORDER BY position ASC, id DESC",
            (owner_key,),
        )
        return _rows(cur)


def toggle_channel_favorite(
    ch: dict[str, Any], owner_key: str = "global"
) -> dict[str, Any]:
    url = str(ch.get("url") or "").strip()
    if not url:
        return {"favorited": False}
    with _LOCK, _connect() as conn:
        existing = conn.execute(
            "SELECT id FROM channel_favorites WHERE owner_key = ? AND url = ?",
            (owner_key, url),
        ).fetchone()
        if existing:
            conn.execute("DELETE FROM channel_favorites WHERE id = ?", (existing["id"],))
            return {"favorited": False, "url": url}
        max_pos = conn.execute(
            "SELECT COALESCE(MAX(position), -1) FROM channel_favorites WHERE owner_key = ?",
            (owner_key,),
        ).fetchone()[0]
        conn.execute(
            "INSERT INTO channel_favorites(owner_key, url, name, logo, group_name, provider, position, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
            (
                owner_key,
                url,
                str(ch.get("name") or ""),
                str(ch.get("logo") or ""),
                str(ch.get("group") or ""),
                str(ch.get("provider") or ""),
                int(max_pos) + 1,
                time.time(),
            ),
        )
        return {"favorited": True, "url": url}


def reorder_channel_favorites(urls: list[str], owner_key: str = "global") -> None:
    with _LOCK, _connect() as conn:
        for idx, url in enumerate(urls):
            conn.execute(
                "UPDATE channel_favorites SET position = ? WHERE owner_key = ? AND url = ?",
                (idx, owner_key, str(url)),
            )


def list_custom_groups(owner_key: str = "global") -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        groups = _rows(
            conn.execute(
                "SELECT * FROM custom_groups WHERE owner_key = ? ORDER BY id DESC",
                (owner_key,),
            )
        )
        for g in groups:
            chs = conn.execute(
                "SELECT channel_json FROM custom_group_channels WHERE group_id = ?",
                (g["id"],),
            ).fetchall()
            g["channels"] = [json.loads(c["channel_json"]) for c in chs]
        return groups


def create_custom_group(name: str, owner_key: str = "global") -> dict[str, Any]:
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "INSERT INTO custom_groups(owner_key, name, created_at) VALUES(?, ?, ?)",
            (owner_key, name.strip(), time.time()),
        )
        return {"id": cur.lastrowid, "name": name.strip(), "channels": []}


def delete_custom_group(group_id: int, owner_key: str = "global") -> bool:
    with _LOCK, _connect() as conn:
        cur = conn.execute(
            "DELETE FROM custom_groups WHERE id = ? AND owner_key = ?",
            (int(group_id), owner_key),
        )
        return cur.rowcount > 0


def set_channel_in_custom_group(
    group_id: int,
    ch: dict[str, Any],
    member: bool = True,
    owner_key: str = "global",
) -> dict[str, Any]:
    url = str(ch.get("url") or "").strip()
    if not url:
        return {"updated": False}
    with _LOCK, _connect() as conn:
        grp = conn.execute(
            "SELECT id FROM custom_groups WHERE id = ? AND owner_key = ?",
            (int(group_id), owner_key),
        ).fetchone()
        if not grp:
            return {"updated": False}
        if member:
            conn.execute(
                "INSERT INTO custom_group_channels(group_id, url, channel_json) VALUES(?, ?, ?) "
                "ON CONFLICT(group_id, url) DO UPDATE SET channel_json = excluded.channel_json",
                (int(group_id), url, json.dumps(ch)),
            )
        else:
            conn.execute(
                "DELETE FROM custom_group_channels WHERE group_id = ? AND url = ?",
                (int(group_id), url),
            )
    return {"updated": True, "member": member}


def list_hidden_channels(owner_key: str = "global") -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        return _rows(
            conn.execute(
                "SELECT url, name, created_at FROM hidden_channels WHERE owner_key = ? ORDER BY created_at DESC",
                (owner_key,),
            )
        )


def set_channel_hidden(
    url: str, hidden: bool = True, name: str = "", owner_key: str = "global"
) -> dict[str, Any]:
    with _LOCK, _connect() as conn:
        if hidden:
            conn.execute(
                "INSERT OR REPLACE INTO hidden_channels(owner_key, url, name, created_at) "
                "VALUES(?, ?, ?, ?)",
                (owner_key, url, name, time.time()),
            )
        else:
            conn.execute(
                "DELETE FROM hidden_channels WHERE owner_key = ? AND url = ?",
                (owner_key, url),
            )
    return {"url": url, "hidden": hidden}


# ── History & Bookmarks ─────────────────────────────────────────────────────

def list_watch_history(limit: int = 50, owner_key: str = "global") -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        return _rows(
            conn.execute(
                "SELECT * FROM watch_history WHERE owner_key = ? ORDER BY updated_at DESC LIMIT ?",
                (owner_key, int(limit)),
            )
        )


def upsert_watch_history(
    data: dict[str, Any], owner_key: str = "global"
) -> dict[str, Any]:
    item_key = str(
        data.get("item_key") or data.get("meta_link") or data.get("stream_url") or ""
    ).strip()
    if not item_key:
        return {}
    now = time.time()
    pos = float(data.get("position_sec") or 0)
    dur = float(data.get("duration_sec") or 0)
    with _LOCK, _connect() as conn:
        conn.execute(
            """
            INSERT INTO watch_history(
                owner_key, item_key, title, subtitle, poster, stream_url,
                media_type, provider_url, scraper_value, meta_link,
                position_sec, duration_sec, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_key, item_key) DO UPDATE SET
                title = excluded.title,
                subtitle = excluded.subtitle,
                poster = COALESCE(NULLIF(excluded.poster, ''), poster),
                stream_url = excluded.stream_url,
                media_type = excluded.media_type,
                provider_url = excluded.provider_url,
                scraper_value = excluded.scraper_value,
                meta_link = excluded.meta_link,
                position_sec = excluded.position_sec,
                duration_sec = excluded.duration_sec,
                updated_at = excluded.updated_at
            """,
            (
                owner_key,
                item_key,
                str(data.get("title") or "Untitled"),
                str(data.get("subtitle") or ""),
                str(data.get("poster") or ""),
                str(data.get("stream_url") or ""),
                str(data.get("media_type") or "movie"),
                str(data.get("provider_url") or ""),
                str(data.get("scraper_value") or ""),
                str(data.get("meta_link") or ""),
                pos,
                dur,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM watch_history WHERE owner_key = ? AND item_key = ?",
            (owner_key, item_key),
        ).fetchone()
        return dict(row) if row else {}


def clear_watch_history(item_id: int | None = None, owner_key: str = "global") -> None:
    with _LOCK, _connect() as conn:
        if item_id is not None:
            conn.execute(
                "DELETE FROM watch_history WHERE id = ? AND owner_key = ?",
                (int(item_id), owner_key),
            )
        else:
            conn.execute("DELETE FROM watch_history WHERE owner_key = ?", (owner_key,))


def list_bookmarks(owner_key: str = "global") -> list[dict[str, Any]]:
    with _LOCK, _connect() as conn:
        return _rows(
            conn.execute(
                "SELECT * FROM bookmarks WHERE owner_key = ? ORDER BY created_at DESC",
                (owner_key,),
            )
        )


def toggle_bookmark(data: dict[str, Any], owner_key: str = "global") -> dict[str, Any]:
    item_key = str(data.get("item_key") or data.get("meta_link") or "").strip()
    if not item_key:
        return {"bookmarked": False}
    with _LOCK, _connect() as conn:
        existing = conn.execute(
            "SELECT id FROM bookmarks WHERE owner_key = ? AND item_key = ?",
            (owner_key, item_key),
        ).fetchone()
        if existing:
            conn.execute("DELETE FROM bookmarks WHERE id = ?", (existing["id"],))
            return {"bookmarked": False, "item_key": item_key}
        conn.execute(
            """
            INSERT INTO bookmarks(
                owner_key, item_key, title, poster, media_type,
                provider_url, scraper_value, meta_link, created_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                owner_key,
                item_key,
                str(data.get("title") or "Untitled"),
                str(data.get("poster") or ""),
                str(data.get("media_type") or "movie"),
                str(data.get("provider_url") or ""),
                str(data.get("scraper_value") or ""),
                str(data.get("meta_link") or ""),
                time.time(),
            ),
        )
        return {"bookmarked": True, "item_key": item_key}


# ── Backup / Restore ────────────────────────────────────────────────────────

def export_backup(owner_key: str = "global") -> dict[str, Any]:
    return {
        "version": "2.6",
        "exported_at": time.time(),
        "providers": list_providers(None, False, owner_key),
        "extensions": get_installed_extensions(owner_key),
        "settings": get_all_settings(owner_key),
        "favorites": list_channel_favorites(owner_key),
        "bookmarks": list_bookmarks(owner_key),
        "history": list_watch_history(100, owner_key),
    }


def import_backup(data: dict[str, Any], owner_key: str = "global") -> dict[str, int]:
    counts = {"providers": 0, "extensions": 0, "settings": 0, "bookmarks": 0}
    for p in data.get("providers") or []:
        if isinstance(p, dict) and p.get("url"):
            p_url = str(p["url"]).strip()
            if p_url.lower().startswith("file:"):
                continue
            add_provider(
                str(p.get("name") or "Provider"),
                p_url,
                str(p.get("type") or "VEGA"),
                str(p.get("user_agent") or ""),
                owner_key,
            )
            counts["providers"] += 1
    for ext in data.get("extensions") or []:
        if isinstance(ext, str) and ext.strip():
            set_extension_installed(ext.strip(), True, "", owner_key)
            counts["extensions"] += 1
    for k, v in (data.get("settings") or {}).items():
        if str(k) in INTERNAL_SETTING_KEYS:
            continue
        set_setting(str(k), str(v), owner_key)
        counts["settings"] += 1
    for b in data.get("bookmarks") or []:
        if isinstance(b, dict) and (b.get("item_key") or b.get("meta_link")):
            toggle_bookmark(b, owner_key)
            counts["bookmarks"] += 1
    return counts
