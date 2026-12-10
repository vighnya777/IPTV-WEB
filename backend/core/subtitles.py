"""Subtitle search and SRT -> WebVTT converter."""

from __future__ import annotations

import re
from typing import Any

import requests

_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def srt_to_vtt(srt_text: str) -> str:
    text = (srt_text or "").replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")
    if text.lstrip().upper().startswith("WEBVTT"):
        return text
    converted = re.sub(
        r"(\d{2}:\d{2}:\d{2}),(\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}),(\d{3})",
        r"\1.\2 --> \3.\4",
        text,
    )
    return "WEBVTT\n\n" + converted


def fetch_subtitles_for_imdb(
    imdb_id: str, media_type: str = "movie", season: int | None = None, episode: int | None = None
) -> list[dict[str, Any]]:
    if not imdb_id:
        return []
    kind = "series" if media_type == "series" else "movie"
    sub_id = f"{imdb_id}:{season}:{episode}" if (kind == "series" and season and episode) else imdb_id
    url = f"https://opensubtitles-v3.strem.io/subtitles/{kind}/{sub_id}.json"
    try:
        resp = requests.get(url, headers={"User-Agent": _UA}, timeout=6)
        if not resp.ok:
            return []
        subs = (resp.json() or {}).get("subtitles") or []
        out: list[dict[str, Any]] = []
        for s in subs[:20]:
            if s.get("url"):
                out.append(
                    {
                        "lang": str(s.get("lang") or "en"),
                        "url": str(s["url"]),
                        "label": str(s.get("lang") or "English").upper(),
                    }
                )
        return out
    except Exception:
        return []
