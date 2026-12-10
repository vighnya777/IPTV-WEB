"""Vega extension manifest loader, JS runner bridge, and auto-fallback stream resolver."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
import urllib.parse
from pathlib import Path
from typing import Any

import requests

from backend.core import stream_selector

_FILE_CACHE: dict[str, tuple[float, str]] = {}
_MANIFEST_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_API_CACHE: dict[str, tuple[float, Any]] = {}
_BASE_URLS_CACHE: tuple[float, dict[str, Any]] = (0.0, {})

_FILE_TTL = 6 * 3600.0
_MANIFEST_TTL = 600.0
_API_TTL = 600.0
_BASE_URLS_TTL = 900.0

_EXEC_SCRIPT = Path(__file__).resolve().parent / "vega_exec.mjs"
_BASE_URLS_SOURCE = (
    "https://raw.githubusercontent.com/himanshu8443/providers/main/modflix.json"
)


def clear_api_cache() -> None:
    _API_CACHE.clear()


def resolve_vega_repo_url(raw: str, default_author: str = "vega-org") -> str:
    trimmed = str(raw or "").strip().rstrip("/")
    if not trimmed:
        return ""
    low = trimmed.lower()
    if not low.startswith(("http://", "https://")):
        if any(
            low.startswith(p)
            for p in (
                "github.com/",
                "raw.githubusercontent.com/",
                "codeberg.org/",
                "gitlab.com/",
                "bitbucket.org/",
            )
        ):
            trimmed = "https://" + trimmed
            low = trimmed.lower()

    if not low.startswith(("http://", "https://")):
        parts = [p for p in trimmed.split("/") if p]
        if len(parts) == 1:
            return f"https://raw.githubusercontent.com/{default_author}/{parts[0]}/refs/heads/main"
        if len(parts) >= 2:
            owner = default_author if parts[0].lower() == "vega" else parts[0]
            return f"https://raw.githubusercontent.com/{owner}/{parts[1]}/refs/heads/main"
        return trimmed

    parsed = urllib.parse.urlparse(trimmed)
    host = (parsed.hostname or "").lower().removeprefix("www.")
    segs = [s for s in parsed.path.split("/") if s]
    if segs and segs[-1].lower() == "manifest.json":
        segs.pop()

    if host == "github.com" and len(segs) >= 2:
        owner = default_author if segs[0].lower() == "vega" else segs[0]
        repo = re.sub(r"\.git$", "", segs[1], flags=re.IGNORECASE)
        branch = segs[3] if len(segs) >= 4 and segs[2] in ("tree", "blob") else "main"
        return f"https://raw.githubusercontent.com/{owner}/{repo}/refs/heads/{branch}"
    if host == "raw.githubusercontent.com" and len(segs) >= 3:
        owner = default_author if segs[0].lower() == "vega" else segs[0]
        return f"https://raw.githubusercontent.com/{owner}/{segs[1]}/{'/'.join(segs[2:])}"
    if host == "codeberg.org" and len(segs) >= 2:
        branch = (
            segs[4]
            if len(segs) >= 5 and segs[2] in ("raw", "src") and segs[3] == "branch"
            else "main"
        )
        repo_name = re.sub(r"\.git$", "", segs[1], flags=re.IGNORECASE)
        return f"https://codeberg.org/{segs[0]}/{repo_name}/raw/branch/{branch}"
    return f"{parsed.scheme}://{parsed.netloc}/{'/'.join(segs)}".rstrip("/")


def _fetch_text(url: str, ttl: float = _FILE_TTL, force: bool = False) -> str:
    if not force:
        cached = _FILE_CACHE.get(url)
        if cached and (time.time() - cached[0]) < ttl:
            return cached[1]
    resp = requests.get(
        url, headers={"User-Agent": stream_selector.CHROME_UA}, timeout=12
    )
    resp.raise_for_status()
    _FILE_CACHE[url] = (time.time(), resp.text)
    return resp.text


def _get_base_urls() -> dict[str, Any]:
    global _BASE_URLS_CACHE
    if _BASE_URLS_CACHE[1] and (time.time() - _BASE_URLS_CACHE[0]) < _BASE_URLS_TTL:
        return _BASE_URLS_CACHE[1]
    try:
        resp = requests.get(_BASE_URLS_SOURCE, timeout=8)
        if resp.ok:
            data = resp.json()
            if isinstance(data, dict):
                _BASE_URLS_CACHE = (time.time(), data)
                return data
    except Exception:
        pass
    return _BASE_URLS_CACHE[1]


def fetch_manifest(repo_url: str, force: bool = False) -> list[dict[str, Any]]:
    base = resolve_vega_repo_url(repo_url)
    if not force:
        cached = _MANIFEST_CACHE.get(base)
        if cached and (time.time() - cached[0]) < _MANIFEST_TTL:
            return cached[1]
    raw = _fetch_text(f"{base}/manifest.json", ttl=_MANIFEST_TTL, force=force)
    items = json.loads(raw)
    out: list[dict[str, Any]] = []
    if isinstance(items, list):
        for it in items:
            if isinstance(it, dict) and it.get("value") and not it.get("disabled"):
                out.append(
                    {
                        "value": str(it["value"]),
                        "display_name": str(it.get("display_name") or it["value"]),
                        "version": str(it.get("version") or "1.0"),
                        "icon": str(it.get("icon") or ""),
                        "type": str(it.get("type") or "global"),
                    }
                )
    _MANIFEST_CACHE[base] = (time.time(), out)
    return out


def _run_node_action(
    repo_url: str,
    scraper_value: str,
    filename: str,
    action: str,
    args: list[Any],
    timeout_sec: int = 25,
) -> Any:
    node_bin = shutil.which("node")
    if not node_bin:
        raise RuntimeError("Node.js runtime is required to execute Vega extensions")
    base = resolve_vega_repo_url(repo_url)
    code = _fetch_text(f"{base}/dist/{scraper_value}/{filename}")
    payload = json.dumps(
        {
            "action": action,
            "code": code,
            "args": args,
            "baseUrls": _get_base_urls(),
        }
    )
    proc = subprocess.run(
        [node_bin, str(_EXEC_SCRIPT)],
        input=payload,
        capture_output=True,
        text=True,
        timeout=timeout_sec,
    )
    out_text = (proc.stdout or "").strip()
    if not out_text:
        raise RuntimeError(proc.stderr.strip() or f"Empty output from {scraper_value}/{filename}")
    parsed = json.loads(out_text)
    if not parsed.get("ok"):
        raise RuntimeError(parsed.get("error") or f"Action {action} failed")
    return parsed.get("result")


def get_catalog(
    repo_url: str, scraper_value: str, force: bool = False, owner_key: str = "global"
) -> dict[str, Any]:
    ck = f"cat:{repo_url}:{scraper_value}"
    if not force and ck in _API_CACHE and (time.time() - _API_CACHE[ck][0]) < _API_TTL:
        return _API_CACHE[ck][1]
    res = _run_node_action(repo_url, scraper_value, "catalog.js", "catalog", [])
    out = res if isinstance(res, dict) else {"catalog": [], "genres": []}
    _API_CACHE[ck] = (time.time(), out)
    return out


def get_posts(
    repo_url: str,
    scraper_value: str,
    filter_str: str = "",
    page: int = 1,
    force: bool = False,
    owner_key: str = "global",
) -> list[dict[str, Any]]:
    ck = f"posts:{repo_url}:{scraper_value}:{filter_str}:{page}"
    if not force and ck in _API_CACHE and (time.time() - _API_CACHE[ck][0]) < _API_TTL:
        return _API_CACHE[ck][1]
    res = _run_node_action(
        repo_url, scraper_value, "posts.js", "posts", [filter_str, page, scraper_value]
    )
    out = res if isinstance(res, list) else []
    _API_CACHE[ck] = (time.time(), out)
    return out


def search_posts(
    repo_url: str,
    scraper_value: str,
    query: str,
    page: int = 1,
    force: bool = False,
    owner_key: str = "global",
) -> list[dict[str, Any]]:
    res = _run_node_action(
        repo_url, scraper_value, "posts.js", "search", [query, page, scraper_value]
    )
    return res if isinstance(res, list) else []


def get_meta(
    repo_url: str,
    scraper_value: str,
    link: str,
    force: bool = False,
    owner_key: str = "global",
) -> dict[str, Any]:
    ck = f"meta:{repo_url}:{scraper_value}:{link}"
    if not force and ck in _API_CACHE and (time.time() - _API_CACHE[ck][0]) < _API_TTL:
        return _API_CACHE[ck][1]
    res = _run_node_action(
        repo_url, scraper_value, "meta.js", "meta", [link, scraper_value]
    )
    out = res if isinstance(res, dict) else {}
    _API_CACHE[ck] = (time.time(), out)
    return out


def get_episodes(
    repo_url: str,
    scraper_value: str,
    url: str,
    force: bool = False,
    owner_key: str = "global",
) -> list[dict[str, Any]]:
    ck = f"eps:{repo_url}:{scraper_value}:{url}"
    if not force and ck in _API_CACHE and (time.time() - _API_CACHE[ck][0]) < _API_TTL:
        return _API_CACHE[ck][1]
    res = _run_node_action(
        repo_url, scraper_value, "episodes.js", "episodes", [url]
    )
    out = res if isinstance(res, list) else []
    _API_CACHE[ck] = (time.time(), out)
    return out


def get_streams(
    repo_url: str,
    scraper_value: str,
    link: str,
    media_type: str = "movie",
) -> list[dict[str, Any]]:
    res = _run_node_action(
        repo_url, scraper_value, "stream.js", "stream", [link, media_type]
    )
    return res if isinstance(res, list) else []


def resolve_with_auto_fallback(
    repo_url: str,
    scraper_value: str,
    initial_link: str,
    media_type: str = "movie",
    meta: dict[str, Any] | None = None,
    item_title: str = "",
    movie_title: str = "",
    season_title: str = "",
    owner_key: str = "global",
) -> dict[str, Any]:
    candidates: list[dict[str, Any]] = []
    errors: list[str] = []

    try:
        raw = get_streams(repo_url, scraper_value, initial_link, media_type)
        for s in raw:
            if isinstance(s, dict) and s.get("link"):
                candidates.append(s)
    except Exception as exc:
        errors.append(str(exc))

    # Fallback: try direct download links if initial link returned nothing
    if not candidates and initial_link.lower().startswith(("http://", "https://")):
        if any(
            ext in initial_link.lower().split("?", 1)[0]
            for ext in (".mp4", ".mkv", ".m3u8", ".webm", ".zip")
        ):
            candidates.append(
                {"server": "Direct Link", "link": initial_link, "type": "mp4"}
            )

    ranked = stream_selector.filter_and_rank_playable(candidates)
    return {
        "streams": ranked,
        "resolved_count": len(ranked),
        "error": "" if ranked else (errors[0] if errors else "No playable streams found."),
    }
