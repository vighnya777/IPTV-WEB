"""HTTP Range-based Remote ZIP central-directory inspector and entry streamer."""

from __future__ import annotations

import struct
import zlib
from typing import Any, Iterator

import requests

VIDEO_EXTS = (".mp4", ".mkv", ".webm", ".avi", ".mov", ".m4v", ".ts", ".flv", ".mpg", ".mpeg")
_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _merge_headers(headers: dict[str, str] | None) -> dict[str, str]:
    h = {"User-Agent": _UA, "Accept": "*/*"}
    if headers:
        for k, v in headers.items():
            if k.lower() != "range" and v:
                h[k] = v
    return h


def _fetch_range(url: str, start: int, end: int, headers: dict[str, str]) -> tuple[bytes, int]:
    req_h = dict(headers)
    req_h["Range"] = f"bytes={start}-{end}"
    resp = requests.get(url, headers=req_h, timeout=15)
    resp.raise_for_status()
    cr = resp.headers.get("Content-Range", "")
    total = 0
    if "/" in cr:
        t = cr.rsplit("/", 1)[-1].strip()
        if t.isdigit():
            total = int(t)
    elif resp.headers.get("Content-Length", "").isdigit():
        total = int(resp.headers["Content-Length"])
    return resp.content, total


def inspect_remote_zip(url: str, headers: dict[str, str] | None = None) -> dict[str, Any]:
    hdrs = _merge_headers(headers)
    head = requests.head(url, headers=hdrs, allow_redirects=True, timeout=12)
    cl = head.headers.get("Content-Length", "")
    total_size = int(cl) if cl.isdigit() else 0
    if total_size <= 0:
        _, total_size = _fetch_range(url, 0, 0, hdrs)
    if total_size < 22:
        raise ValueError("Remote archive is too small to be a valid ZIP file")

    tail_len = min(65557, total_size)
    tail_bytes, _ = _fetch_range(url, total_size - tail_len, total_size - 1, hdrs)
    eocd_pos = tail_bytes.rfind(b"PK\x05\x06")
    if eocd_pos < 0:
        raise ValueError("Could not locate ZIP End of Central Directory")

    cd_size, cd_offset = struct.unpack_from("<II", tail_bytes, eocd_pos + 12)
    if cd_offset == 0xFFFFFFFF or cd_size == 0xFFFFFFFF:
        z64_loc = tail_bytes.rfind(b"PK\x06\x07", 0, eocd_pos)
        if z64_loc >= 0:
            z64_off = struct.unpack_from("<Q", tail_bytes, z64_loc + 8)[0]
            z64_buf, _ = _fetch_range(url, z64_off, z64_off + 55, hdrs)
            if z64_buf.startswith(b"PK\x06\x06"):
                cd_size, cd_offset = struct.unpack_from("<QQ", z64_buf, 40)

    cd_buf, _ = _fetch_range(url, cd_offset, cd_offset + cd_size - 1, hdrs)
    entries: list[dict[str, Any]] = []
    pos = 0
    idx = 0
    while pos + 46 <= len(cd_buf):
        if cd_buf[pos : pos + 4] != b"PK\x01\x02":
            break
        (
            method,
            comp_size,
            uncomp_size,
            name_len,
            extra_len,
            comment_len,
            local_offset,
        ) = struct.unpack_from("<HxxxxxxIIHHHxxxxxxxxI", cd_buf, pos + 10)
        name_bytes = cd_buf[pos + 46 : pos + 46 + name_len]
        extra = cd_buf[pos + 46 + name_len : pos + 46 + name_len + extra_len]
        name = name_bytes.decode("utf-8", errors="replace")

        # ZIP64 extra field
        if comp_size == 0xFFFFFFFF or uncomp_size == 0xFFFFFFFF or local_offset == 0xFFFFFFFF:
            ep = 0
            while ep + 4 <= len(extra):
                hid, hsz = struct.unpack_from("<HH", extra, ep)
                if hid == 0x0001:
                    vals = extra[ep + 4 : ep + 4 + hsz]
                    vp = 0
                    if uncomp_size == 0xFFFFFFFF and vp + 8 <= len(vals):
                        uncomp_size = struct.unpack_from("<Q", vals, vp)[0]
                        vp += 8
                    if comp_size == 0xFFFFFFFF and vp + 8 <= len(vals):
                        comp_size = struct.unpack_from("<Q", vals, vp)[0]
                        vp += 8
                    if local_offset == 0xFFFFFFFF and vp + 8 <= len(vals):
                        local_offset = struct.unpack_from("<Q", vals, vp)[0]
                    break
                ep += 4 + hsz

        pos += 46 + name_len + extra_len + comment_len
        if name.endswith("/"):
            continue
        is_video = name.lower().endswith(VIDEO_EXTS)
        entries.append(
            {
                "index": idx,
                "name": name,
                "basename": name.rsplit("/", 1)[-1],
                "method": method,
                "compressed_size": comp_size,
                "size": uncomp_size,
                "local_offset": local_offset,
                "is_video": is_video,
            }
        )
        idx += 1

    return {"total_size": total_size, "entries": entries}


def locate_entry_data_offset(
    url: str, local_offset: int, headers: dict[str, str] | None = None
) -> int:
    hdrs = _merge_headers(headers)
    lfh, _ = _fetch_range(url, local_offset, local_offset + 29, hdrs)
    if len(lfh) < 30 or not lfh.startswith(b"PK\x03\x04"):
        raise ValueError("Invalid ZIP local file header")
    name_len, extra_len = struct.unpack_from("<HH", lfh, 26)
    return local_offset + 30 + name_len + extra_len


def stream_zip_entry(
    url: str,
    entry: dict[str, Any],
    headers: dict[str, str] | None = None,
    range_start: int = 0,
    range_end: int | None = None,
) -> Iterator[bytes]:
    hdrs = _merge_headers(headers)
    data_offset = locate_entry_data_offset(url, int(entry["local_offset"]), hdrs)
    method = int(entry["method"])
    comp_size = int(entry["compressed_size"])

    if method == 0:  # STORED (supports exact byte-range seeking)
        start = data_offset + max(0, range_start)
        end = data_offset + (range_end if range_end is not None else comp_size - 1)
        req_h = dict(hdrs)
        req_h["Range"] = f"bytes={start}-{end}"
        with requests.get(url, headers=req_h, stream=True, timeout=20) as resp:
            resp.raise_for_status()
            for chunk in resp.iter_content(chunk_size=65536):
                if chunk:
                    yield chunk
    elif method == 8:  # DEFLATED
        req_h = dict(hdrs)
        req_h["Range"] = f"bytes={data_offset}-{data_offset + comp_size - 1}"
        decomp = zlib.decompressobj(-zlib.MAX_WBITS)
        with requests.get(url, headers=req_h, stream=True, timeout=20) as resp:
            resp.raise_for_status()
            for chunk in resp.iter_content(chunk_size=65536):
                if chunk:
                    out = decomp.decompress(chunk)
                    if out:
                        yield out
            tail = decomp.flush()
            if tail:
                yield tail
    else:
        raise ValueError(f"Unsupported ZIP compression method: {method}")
