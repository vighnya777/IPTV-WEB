"""M3U / M3U8 Live IPTV playlist parser with TTL caching."""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Any

import requests

from backend.core import dns_resolver

_UPLOADS_DIR = (Path(__file__).resolve().parent.parent.parent / "uploads").resolve()

_PLAYLIST_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_CACHE_TTL = 300.0

_ATTR_RE = re.compile(r'([\w-]+)="([^"]*)"')
_DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def clear_playlist_cache() -> None:
    _PLAYLIST_CACHE.clear()


def parse_m3u_text(text: str, provider_name: str = "IPTV") -> list[dict[str, Any]]:
    channels: list[dict[str, Any]] = []
    meta: dict[str, str] | None = None
    extra_headers: dict[str, str] = {}

    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("#EXTINF:"):
            attrs = dict(_ATTR_RE.findall(line))
            title = line.split(",", 1)[1].strip() if "," in line else "Channel"
            meta = {
                "name": attrs.get("tvg-name") or title or "Channel",
                "logo": attrs.get("tvg-logo") or "",
                "group": attrs.get("group-title") or "Uncategorized",
                "tvg_id": attrs.get("tvg-id") or "",
            }
            extra_headers = {}
        elif line.startswith("#EXTVLCOPT:"):
            opt = line.split(":", 1)[1].strip()
            if opt.lower().startswith("http-user-agent="):
                extra_headers["User-Agent"] = opt.split("=", 1)[1].strip()
            elif opt.lower().startswith("http-referrer="):
                extra_headers["Referer"] = opt.split("=", 1)[1].strip()
        elif not line.startswith("#"):
            url = line
            if "|" in url:
                url = url.split("|", 1)[0].strip()
            if meta is None:
                meta = {
                    "name": url.rsplit("/", 1)[-1] or "Channel",
                    "logo": "",
                    "group": "Uncategorized",
                    "tvg_id": "",
                }
            channels.append(
                {
                    "name": meta["name"],
                    "url": url,
                    "logo": meta["logo"],
                    "group": meta["group"],
                    "tvg_id": meta["tvg_id"],
                    "provider": provider_name,
                    "headers": dict(extra_headers),
                }
            )
            meta = None
            extra_headers = {}
    return channels


def fetch_m3u_channels(
    url: str,
    provider_name: str = "IPTV",
    user_agent: str = "",
    force: bool = False,
) -> list[dict[str, Any]]:
    cache_key = f"{url}|{provider_name}"
    if not force:
        cached = _PLAYLIST_CACHE.get(cache_key)
        if cached and (time.time() - cached[0]) < _CACHE_TTL:
            return cached[1]

    if url.lower().startswith("file://"):
        local_path = Path(url[7:]).resolve()
        if not local_path.is_relative_to(_UPLOADS_DIR):
            raise ValueError("Local file:// playlists are restricted to the uploads directory")
        text = local_path.read_text(encoding="utf-8", errors="replace")
    else:
        ok, err = dns_resolver.is_safe_public_http_url(url)
        if not ok:
            raise ValueError(err or "Invalid playlist URL")
        resp = requests.get(
            url,
            headers={"User-Agent": user_agent or _DEFAULT_UA, "Accept": "*/*"},
            timeout=15,
        )
        resp.raise_for_status()
        text = resp.text

    channels = parse_m3u_text(text, provider_name)
    _PLAYLIST_CACHE[cache_key] = (time.time(), channels)
    return channels
