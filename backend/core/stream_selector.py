"""Parallel stream probing, dead-link filtering, tier ranking, and MKV/HEVC codec detection."""

from __future__ import annotations

import concurrent.futures
import re
import time
from typing import Any

import requests

CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

ARCHIVE_EXTS = (".rar", ".7z", ".tar", ".gz", ".bz2", ".iso", ".apk", ".exe", ".pdf")
DEAD_MARKERS = (
    "file not found",
    "file was deleted",
    "has been deleted",
    "link expired",
    "download limit",
    "bandwidth limit",
    "access denied",
    "404 not found",
    "captcha_required",
    "file_rate_limited",
    "hotlinking_not_allowed",
)

_TIER_RANK = {
    "FAST_LIVE": 0,
    "RECOVERABLE": 1,
    "ZIP_PACK": 2,
    "DEAD": 9,
}

_LABEL_HEVC_RE = re.compile(r"\b(hevc|x265|h265|10bit|10-bit)\b", re.IGNORECASE)
_LABEL_AUDIO_RE = re.compile(
    r"\b(ac3|eac3|ddp?5\.1|dts|truehd|atmos)\b", re.IGNORECASE
)
_LABEL_ANY_TRANSCODE_RE = re.compile(
    r"\b(hevc|x265|h265|10bit|10-bit|ac3|eac3|ddp?5\.1|dts|truehd|atmos)\b",
    re.IGNORECASE,
)


def split_piped_url(raw_url: str) -> tuple[str, dict[str, str]]:
    s = str(raw_url or "").strip()
    if "|" not in s:
        return s, {}
    base, hdr_str = s.split("|", 1)
    hdrs: dict[str, str] = {}
    for part in hdr_str.split("&"):
        if "=" in part:
            k, v = part.split("=", 1)
            k, v = k.strip(), v.strip()
            if k and v:
                hdrs[k] = v
    return base.strip(), hdrs


def classify_probe(
    status_code: int,
    content_type: str,
    head_bytes: bytes,
    url: str = "",
) -> tuple[str, int]:
    ct = (content_type or "").lower()
    url_clean = (url or "").lower().split("?", 1)[0]

    if any(url_clean.endswith(ext) for ext in ARCHIVE_EXTS):
        return "DEAD", 9
    if any(bad in ct for bad in ("application/x-rar", "application/pdf", "image/")):
        return "DEAD", 9

    head_lower = head_bytes.decode("latin1", errors="ignore").lstrip().lower()

    if 200 <= status_code <= 299:
        is_html = (ct.startswith("text/html") or "xhtml" in ct) and any(
            m in head_lower for m in ("<!doctype html", "<html", "<head", "<body")
        )
        is_dead_text = any(m in head_lower for m in DEAD_MARKERS)
        is_error_json = "json" in ct and any(
            k in head_lower for k in ("limit", "expired", "error", "not found")
        )
        if is_html or is_dead_text or is_error_json:
            return "DEAD", 9

        is_zip_magic = len(head_bytes) >= 4 and head_bytes[:4] == b"PK\x03\x04"
        if (
            is_zip_magic
            or "application/zip" in ct
            or "application/x-zip" in ct
            or ".zip" in (url or "").lower()
        ):
            return "ZIP_PACK", 2

        is_ebml_mkv = len(head_bytes) >= 4 and head_bytes[:4] == b"\x1a\x45\xdf\xa3"
        if "mpegurl" in ct or url_clean.endswith(".m3u8") or head_lower.startswith("#extm3u"):
            return "FAST_LIVE", 0
        if (
            "video/mp4" in ct
            or "video/webm" in ct
            or url_clean.endswith((".mp4", ".m4v", ".webm"))
        ):
            return "FAST_LIVE", 0
        if (
            "matroska" in ct
            or "video/mkv" in ct
            or "x-msvideo" in ct
            or url_clean.endswith((".mkv", ".avi", ".flv"))
            or is_ebml_mkv
        ):
            return "FAST_LIVE", 2
        return "FAST_LIVE", 1

    # Explicit JSON/HTML error blocks on 401/403 (e.g. Pixeldrain hotlink captcha block)
    if status_code in (401, 403):
        if (
            "json" in ct
            or "text/html" in ct
            or "captcha_required" in head_lower
            or "hotlinking_not_allowed" in head_lower
            or "file_rate_limited" in head_lower
            or "access denied" in head_lower
        ):
            return "DEAD", 9
        return "RECOVERABLE", 2

    if status_code in (405, 416, 429, 503):
        return "RECOVERABLE", 2

    return "DEAD", 9


def detect_mkv_codec_info(
    head_bytes: bytes,
    content_type: str,
    url: str,
    stream: dict[str, Any],
) -> dict[str, Any]:
    ct = (content_type or "").lower()
    url_clean = (url or "").lower().split("?", 1)[0]
    is_ebml = len(head_bytes) >= 4 and head_bytes[:4] == b"\x1a\x45\xdf\xa3"
    is_mkv = (
        is_ebml
        or "matroska" in ct
        or "video/mkv" in ct
        or url_clean.endswith(".mkv")
        or str(stream.get("type") or "").lower() == "mkv"
    )
    ascii_head = head_bytes.decode("latin1", errors="ignore")
    label = f"{stream.get('server') or ''} {stream.get('quality') or ''} {url}".lower()

    if not is_mkv:
        is_hevc = (
            "hvc1" in ascii_head
            or "hev1" in ascii_head
            or bool(_LABEL_HEVC_RE.search(label))
        )
        is_dolby = (
            "ac-3" in ascii_head
            or "ec-3" in ascii_head
            or bool(_LABEL_AUDIO_RE.search(label))
        )
        return {
            "is_mkv": False,
            "needs_transcode": is_hevc or is_dolby,
            "codec_hint": "HEVC" if is_hevc else ("Dolby/DTS" if is_dolby else ""),
        }

    has_hevc = "V_MPEGH/ISO/HEVC" in ascii_head
    has_bad_audio = any(
        tag in ascii_head
        for tag in ("A_AC3", "A_EAC3", "A_DTS", "A_TRUEHD", "A_MLP")
    )
    label_hints = bool(_LABEL_ANY_TRANSCODE_RE.search(label))
    needs_transcode = has_hevc or has_bad_audio or label_hints
    parts: list[str] = []
    if has_hevc:
        parts.append("HEVC")
    if has_bad_audio:
        parts.append("Dolby/DTS")
    return {
        "is_mkv": True,
        "needs_transcode": needs_transcode,
        "codec_hint": "+".join(parts) or "MKV",
    }


def _extract_total_size(
    status: int, headers: Any, ct: str, url: str
) -> int | None:
    if "mpegurl" in ct.lower() or url.lower().split("?", 1)[0].endswith(".m3u8"):
        return None
    cr = headers.get("Content-Range") or headers.get("content-range") or ""
    if "/" in cr:
        total = cr.rsplit("/", 1)[-1].strip()
        if total.isdigit() and int(total) > 0:
            return int(total)
    if status == 200:
        cl = (headers.get("Content-Length") or headers.get("content-length") or "").strip()
        if cl.isdigit() and int(cl) > 0:
            return int(cl)
    return None


def _read_head_bytes(resp: requests.Response, max_bytes: int) -> bytes:
    buf = bytearray()
    try:
        for chunk in resp.iter_content(chunk_size=16384):
            if not chunk:
                break
            buf.extend(chunk)
            if len(buf) >= max_bytes:
                break
    except Exception:
        pass
    finally:
        try:
            resp.close()
        except Exception:
            pass
    return bytes(buf[:max_bytes])


def _probe_one(
    idx: int, stream: dict[str, Any], timeout_sec: float = 3.5
) -> dict[str, Any]:
    url, piped_hdrs = split_piped_url(stream.get("link") or "")
    if not url.lower().startswith(("http://", "https://")):
        return {
            "idx": idx,
            "stream": stream,
            "tier": "FAST_LIVE" if url.lower().startswith(("rtmp://", "rtmps://")) else "DEAD",
            "compat": 2,
            "latency": 0,
            "size_bytes": None,
            "is_mkv": False,
            "needs_transcode": False,
            "codec_hint": "",
        }

    url_path = url.lower().split("?", 1)[0].split("#", 1)[0]
    is_playlist = url_path.endswith((".m3u8", ".m3u"))
    hdrs: dict[str, str] = {"User-Agent": CHROME_UA, "Accept": "*/*"}
    if not is_playlist:
        hdrs["Range"] = "bytes=0-65535"
    for src in (piped_hdrs, stream.get("headers") or {}):
        if isinstance(src, dict):
            for k, v in src.items():
                if str(k).strip() and str(v).strip():
                    hdrs[str(k).strip()] = str(v).strip()

    t0 = time.time()

    def _attempt(use_range: bool) -> dict[str, Any] | None:
        req_h = dict(hdrs)
        if not use_range:
            req_h.pop("Range", None)
        try:
            resp = requests.get(
                url,
                headers=req_h,
                stream=True,
                allow_redirects=True,
                timeout=timeout_sec,
            )
            elapsed = int((time.time() - t0) * 1000)
            if use_range and resp.status_code in (405, 416, 403):
                resp.close()
                return None
            ct = resp.headers.get("Content-Type", "")
            should_read = resp.ok or (
                resp.status_code in (401, 403)
                and ("json" in ct.lower() or "text/" in ct.lower())
            )
            head = (
                _read_head_bytes(resp, 16384 if is_playlist else 65536)
                if should_read
                else b""
            )
            if not should_read:
                resp.close()

            final_url = resp.url or url
            tier, compat = classify_probe(resp.status_code, ct, head, final_url)
            codec = (
                detect_mkv_codec_info(head, ct, final_url, stream)
                if tier == "FAST_LIVE"
                else {"is_mkv": False, "needs_transcode": False, "codec_hint": ""}
            )
            size_bytes = (
                _extract_total_size(resp.status_code, resp.headers, ct, final_url)
                if tier != "DEAD" and resp.ok
                else None
            )
            return {
                "idx": idx,
                "stream": stream,
                "tier": tier,
                "compat": compat,
                "latency": elapsed,
                "size_bytes": size_bytes,
                "is_mkv": codec["is_mkv"],
                "needs_transcode": codec["needs_transcode"],
                "codec_hint": codec["codec_hint"],
            }
        except Exception:
            return None

    outcome = _attempt(not is_playlist)
    if outcome is None and not is_playlist:
        outcome = _attempt(False)
    if outcome is None:
        return {
            "idx": idx,
            "stream": stream,
            "tier": "RECOVERABLE",
            "compat": 3,
            "latency": int((time.time() - t0) * 1000),
            "size_bytes": None,
            "is_mkv": False,
            "needs_transcode": False,
            "codec_hint": "",
        }
    return outcome


def filter_and_rank_playable(
    streams: list[dict[str, Any]],
    max_probe: int = 12,
    timeout_sec: float = 3.5,
) -> list[dict[str, Any]]:
    if not streams:
        return []
    to_probe = streams[:max_probe]
    rest = streams[max_probe:]
    outcomes: list[dict[str, Any]] = []

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(to_probe))) as ex:
        futs = [ex.submit(_probe_one, i, s, timeout_sec) for i, s in enumerate(to_probe)]
        for fut in concurrent.futures.as_completed(futs):
            try:
                outcomes.append(fut.result())
            except Exception:
                pass

    live = [o for o in outcomes if o["tier"] != "DEAD"]
    if not live:
        return []

    # Strictly sort FAST_LIVE ahead of RECOVERABLE and ZIP_PACK, then compat & latency
    live.sort(
        key=lambda o: (
            _TIER_RANK.get(o["tier"], 5),
            o["compat"],
            o["latency"],
            o["idx"],
        )
    )

    ranked: list[dict[str, Any]] = []
    for o in live:
        s = dict(o["stream"])
        if o["size_bytes"]:
            s["size_bytes"] = o["size_bytes"]
        if o["tier"] == "ZIP_PACK":
            s["is_zip_pack"] = True
        if o["is_mkv"]:
            s["is_mkv"] = True
        if o["needs_transcode"]:
            s["needs_transcode"] = True
        if o["codec_hint"]:
            s["codec_hint"] = o["codec_hint"]
        s["probe_status"] = o["tier"]
        ranked.append(s)

    ranked.extend(rest)
    return ranked
