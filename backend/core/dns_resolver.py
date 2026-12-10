"""DNS-over-HTTPS (DoH) resolver with caching and fallback to system DNS."""

from __future__ import annotations

import socket
import time
import urllib.parse
from typing import Any

import requests

DOH_MODES: dict[str, dict[str, Any]] = {
    "cloudflare": {
        "key": "cloudflare",
        "title": "Cloudflare (1.1.1.1)",
        "subtitle": "Fast, privacy-first DNS resolver with zero logging",
        "badge": "Recommended",
        "urls": [
            "https://1.1.1.1/dns-query?name={host}&type=A",
            "https://cloudflare-dns.com/dns-query?name={host}&type=A",
            "https://1.0.0.1/dns-query?name={host}&type=A",
        ],
    },
    "google": {
        "key": "google",
        "title": "Google (8.8.8.8)",
        "subtitle": "Reliable, globally distributed public DNS by Google",
        "badge": "Reliable",
        "urls": [
            "https://8.8.8.8/resolve?name={host}&type=A",
            "https://dns.google/resolve?name={host}&type=A",
        ],
    },
    "adguard": {
        "key": "adguard",
        "title": "AdGuard DNS",
        "subtitle": "Privacy protection with built-in ad and tracker blocking",
        "badge": "Ad-Blocking",
        "urls": [
            "https://dns.adguard-dns.com/resolve?name={host}&type=A",
            "https://94.140.14.14/resolve?name={host}&type=A",
        ],
    },
    "custom": {
        "key": "custom",
        "title": "Custom Resolver",
        "subtitle": "User-defined DNS over HTTPS (DoH) URL",
        "badge": "Custom",
        "urls": [],
    },
    "off": {
        "key": "off",
        "title": "Off (System Default)",
        "subtitle": "Use default DNS provided by your ISP or device",
        "badge": "Default",
        "urls": [],
    },
}

_DNS_CACHE: dict[str, tuple[float, list[str]]] = {}
_DOH_COOLDOWN_UNTIL = 0.0
_CACHE_TTL = 300.0
_COOLDOWN_TTL = 300.0


def clear_dns_cache() -> None:
    global _DOH_COOLDOWN_UNTIL
    _DNS_CACHE.clear()
    _DOH_COOLDOWN_UNTIL = 0.0


def _system_resolve(host: str) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, None)
        return list(dict.fromkeys(info[4][0] for info in infos if info[4]))
    except Exception:
        return []


def resolve_doh(hostname: str, mode: str = "cloudflare", custom_url: str = "") -> list[str]:
    global _DOH_COOLDOWN_UNTIL
    host = (hostname or "").strip().lower()
    if not host:
        return []
    if mode == "off" or time.time() < _DOH_COOLDOWN_UNTIL:
        return _system_resolve(host)

    cache_key = f"{mode}:{host}"
    cached = _DNS_CACHE.get(cache_key)
    if cached and (time.time() - cached[0]) < _CACHE_TTL:
        return cached[1]

    candidates: list[str] = []
    if mode == "custom":
        base = (custom_url or "").strip()
        if base:
            sep = "&" if "?" in base else "?"
            candidates.append(f"{base}{sep}name={{host}}&type=A")
    else:
        candidates = list((DOH_MODES.get(mode) or DOH_MODES["cloudflare"])["urls"])

    for tpl in candidates:
        try:
            url = tpl.replace("{host}", urllib.parse.quote(host, safe=""))
            resp = requests.get(
                url,
                headers={
                    "Accept": "application/dns-json",
                    "User-Agent": "IPTVMinePro-Web-DoH/1.0",
                },
                timeout=3.0,
            )
            if resp.ok:
                data = resp.json()
                ips = [
                    str(ans.get("data", "")).strip()
                    for ans in (data.get("Answer") or [])
                    if ans.get("type") in (1, 28) and ans.get("data")
                ]
                if ips:
                    _DNS_CACHE[cache_key] = (time.time(), ips)
                    return ips
        except Exception:
            continue

    _DOH_COOLDOWN_UNTIL = time.time() + _COOLDOWN_TTL
    return _system_resolve(host)


def test_dns(mode: str, custom_url: str = "") -> dict[str, Any]:
    start = time.time()
    if mode == "custom" and not (custom_url or "").strip():
        return {"success": False, "latency_ms": -1, "message": "Enter a Custom DoH URL first"}
    if mode == "off":
        ips = _system_resolve("google.com")
        return {
            "success": bool(ips),
            "latency_ms": int((time.time() - start) * 1000),
            "ips": ips[:3],
        }
    clear_dns_cache()
    ips = resolve_doh("google.com", mode, custom_url) or resolve_doh("cloudflare.com", mode, custom_url)
    return {
        "success": bool(ips),
        "latency_ms": int((time.time() - start) * 1000),
        "ips": ips[:3],
    }
