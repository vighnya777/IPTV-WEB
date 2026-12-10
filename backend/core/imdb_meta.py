"""IMDb / Cinemeta metadata enrichment, person lookups, and YouTube trailer search."""

from __future__ import annotations

import re
import time
import urllib.parse
from typing import Any

import requests

_META_CACHE: dict[str, tuple[float, Any]] = {}
_TTL = 1800.0
_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _clean_title(raw: str) -> tuple[str, str]:
    s = re.sub(r"\s*[\(\[]?(19|20)\d{2}[\)\]]?.*$", "", raw or "").strip()
    m = re.search(r"\b((?:19|20)\d{2})\b", raw or "")
    year = m.group(1) if m else ""
    s = re.sub(
        r"\b(hindi|dubbed|dual audio|web-?dl|webrip|hdrip|bluray|1080p|720p|480p|4k|uhd|season\s*\d+|s\d+e\d+|all episodes)\b.*$",
        "",
        s,
        flags=re.IGNORECASE,
    ).strip(" -:|")
    return s or (raw or "").strip(), year


def _fetch_cinemeta(media_type: str, imdb_id: str) -> dict[str, Any]:
    kind = "series" if media_type == "series" else "movie"
    url = f"https://v3-cinemeta.strem.io/meta/{kind}/{imdb_id}.json"
    try:
        resp = requests.get(url, headers={"User-Agent": _UA}, timeout=5)
        if resp.ok:
            return (resp.json() or {}).get("meta") or {}
    except Exception:
        pass
    return {}


def _search_imdb_id(title: str, year: str = "") -> str:
    clean = re.sub(r"[^a-zA-Z0-9\s]", " ", title).strip()
    if not clean:
        return ""
    first = clean[0].lower()
    if not first.isalnum():
        first = "a"
    q = urllib.parse.quote(clean)
    url = f"https://v3.sg.media-imdb.com/suggestion/{first}/{q}.json"
    try:
        resp = requests.get(url, headers={"User-Agent": _UA}, timeout=5)
        if not resp.ok:
            return ""
        items = (resp.json() or {}).get("d") or []
        best_id = ""
        for item in items:
            iid = str(item.get("id") or "")
            if not iid.startswith("tt"):
                continue
            if year and str(item.get("y") or "") == year:
                return iid
            if not best_id:
                best_id = iid
        return best_id
    except Exception:
        return ""


def enrich_meta(meta: dict[str, Any] | None, fallback_title: str = "") -> dict[str, Any]:
    out = dict(meta or {})
    title = str(out.get("title") or fallback_title or "").strip()
    if not title:
        return out
    imdb_id = str(out.get("imdbId") or "").strip()
    media_type = str(out.get("type") or "movie").lower()
    clean_t, year = _clean_title(title)

    cache_key = f"meta:{imdb_id or clean_t.lower()}:{media_type}"
    cached = _META_CACHE.get(cache_key)
    if cached and (time.time() - cached[0]) < _TTL:
        extra = cached[1]
    else:
        if not imdb_id:
            imdb_id = _search_imdb_id(clean_t, year)
        extra = _fetch_cinemeta(media_type, imdb_id) if imdb_id else {}
        if extra:
            extra["imdbId"] = imdb_id
        _META_CACHE[cache_key] = (time.time(), extra)

    if extra:
        out.setdefault("imdbId", extra.get("imdbId") or imdb_id)
        if not out.get("synopsis") and extra.get("description"):
            out["synopsis"] = extra["description"]
        if not out.get("background") and extra.get("background"):
            out["background"] = extra["background"]
        if not out.get("image") and extra.get("poster"):
            out["image"] = extra["poster"]
        if not out.get("rating") and extra.get("imdbRating"):
            out["rating"] = extra["imdbRating"]
        if not out.get("year") and extra.get("releaseInfo"):
            out["year"] = str(extra["releaseInfo"])[:4]
        if not out.get("genres") and extra.get("genres"):
            out["genres"] = extra["genres"]
        if not out.get("cast") and extra.get("cast"):
            out["cast"] = extra["cast"]
        if not out.get("director") and extra.get("director"):
            out["director"] = extra["director"]
        if not out.get("runtime") and extra.get("runtime"):
            out["runtime"] = extra["runtime"]
    return out


def search_youtube_trailer(title: str, year: str = "") -> str:
    clean_t, yr = _clean_title(title)
    query = f"{clean_t} {year or yr} official trailer".strip()
    cache_key = f"yt:{query.lower()}"
    cached = _META_CACHE.get(cache_key)
    if cached and (time.time() - cached[0]) < _TTL:
        return str(cached[1])
    try:
        url = f"https://www.youtube.com/results?search_query={urllib.parse.quote(query)}"
        resp = requests.get(url, headers={"User-Agent": _UA}, timeout=6)
        m = re.search(r'"videoId":"([a-zA-Z0-9_-]{11})"', resp.text)
        vid = m.group(1) if m else ""
        _META_CACHE[cache_key] = (time.time(), vid)
        return vid
    except Exception:
        return ""


def fetch_person_info(name: str, role: str = "") -> dict[str, Any]:
    clean = (name or "").strip()
    if not clean:
        return {"name": "", "role": role, "bio": "", "image": "", "credits": []}
    cache_key = f"person:{clean.lower()}"
    cached = _META_CACHE.get(cache_key)
    if cached and (time.time() - cached[0]) < _TTL:
        return cached[1]
    person: dict[str, Any] = {
        "name": clean,
        "role": role,
        "bio": "",
        "image": "",
        "credits": [],
    }
    try:
        slug = urllib.parse.quote(clean.replace(" ", "_"))
        resp = requests.get(
            f"https://en.wikipedia.org/api/rest_v1/page/summary/{slug}",
            headers={"User-Agent": _UA},
            timeout=5,
        )
        if resp.ok:
            data = resp.json()
            person["bio"] = str(data.get("extract") or "")
            thumb = data.get("thumbnail") or {}
            if thumb.get("source"):
                person["image"] = str(thumb["source"])
    except Exception:
        pass
    _META_CACHE[cache_key] = (time.time(), person)
    return person
