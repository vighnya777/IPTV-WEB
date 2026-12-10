"""Lightweight IP geolocation and visitor request logging."""

from __future__ import annotations

import ipaddress
import time
from typing import Any

import requests
from flask import session

from backend.auth import security
from backend.core import database

_GEO_CACHE: dict[str, tuple[float, dict[str, str]]] = {}
_GEO_TTL = 6 * 3600


def _is_private_ip(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
        return addr.is_private or addr.is_loopback or addr.is_reserved
    except ValueError:
        return True


def lookup_ip_geo(ip: str) -> dict[str, str]:
    clean_ip = (ip or "").strip()
    if not clean_ip or _is_private_ip(clean_ip):
        return {"city": "Local", "region": "", "country": "Private Network"}
    cached = _GEO_CACHE.get(clean_ip)
    if cached and (time.time() - cached[0]) < _GEO_TTL:
        return cached[1]
    try:
        resp = requests.get(
            f"http://ip-api.com/json/{clean_ip}?fields=status,country,regionName,city",
            timeout=2.5,
        )
        if resp.ok:
            data = resp.json()
            if data.get("status") == "success":
                geo = {
                    "city": str(data.get("city") or ""),
                    "region": str(data.get("regionName") or ""),
                    "country": str(data.get("country") or ""),
                }
                _GEO_CACHE[clean_ip] = (time.time(), geo)
                return geo
    except Exception:
        pass
    return {"city": "", "region": "", "country": ""}


def format_location(geo: dict[str, str]) -> str:
    parts = [p for p in (geo.get("city"), geo.get("region"), geo.get("country")) if p]
    return ", ".join(parts) if parts else "Unknown"


def record_visit_if_eligible(req: Any, status_code: int) -> None:
    path = str(req.path or "/")
    if (
        path.startswith(("/static/", "/assets/", "/api/proxy", "/api/zip/", "/favicon"))
        or req.method == "OPTIONS"
    ):
        return
    ip = security.get_client_ip(req)
    geo = _GEO_CACHE.get(ip, (0.0, {}))[1]
    loc = format_location(geo) if geo else ("Local" if _is_private_ip(ip) else "")
    database.add_visitor_log(
        ip=ip,
        location=loc,
        path=path,
        method=req.method,
        status_code=status_code,
        user_agent=str(req.headers.get("User-Agent", ""))[:240],
        user_email=str(session.get("user_email") or ""),
    )
