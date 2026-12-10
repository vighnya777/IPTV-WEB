"""Media proxy, on-the-fly ffmpeg H.264/AAC MP4 transcoder, ffprobe duration lookup, and remote ZIP streamer."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import time
import urllib.parse
from typing import Any, Iterator

import requests
from flask import Blueprint, Response, jsonify, request, stream_with_context

from backend.auth import stream_guard
from backend.core import dns_resolver, remote_zip, stream_selector

bp = Blueprint("media", __name__)

_DURATION_CACHE: dict[str, tuple[float, float]] = {}
_DURATION_TTL = 30 * 60.0


def _resolve_media_target(
    token: str = "", raw_url: str = "", raw_headers: str | None = None
) -> tuple[str, dict[str, str]] | None:
    if token:
        unsealed = stream_guard.unseal_stream(token)
        if unsealed:
            return unsealed
    url = (raw_url or "").strip()
    if not url.lower().startswith(("http://", "https://")):
        return None
    ok, _ = dns_resolver.is_safe_public_http_url(url)
    if not ok:
        return None
    hdrs: dict[str, str] = {}
    if raw_headers:
        try:
            parsed = json.loads(raw_headers)
            if isinstance(parsed, dict):
                hdrs = {str(k): str(v) for k, v in parsed.items() if k and v}
        except Exception:
            pass
    return url, hdrs


def build_ffmpeg_header_args(req_headers: dict[str, str]) -> list[str]:
    ua = (
        req_headers.get("User-Agent")
        or req_headers.get("user-agent")
        or stream_selector.CHROME_UA
    )
    extra_lines: list[str] = []
    for k, v in req_headers.items():
        if k.lower() in ("user-agent", "range", "accept-encoding") or not v:
            continue
        extra_lines.append(f"{k}: {v}")
    args = ["-user_agent", ua]
    if extra_lines:
        args.extend(["-headers", "\r\n".join(extra_lines) + "\r\n"])
    return args


def build_ffmpeg_transcode_args(
    ffmpeg_bin: str,
    url: str,
    req_headers: dict[str, str],
    start_sec: float = 0.0,
) -> list[str]:
    args = [
        ffmpeg_bin,
        "-hide_banner",
        "-loglevel",
        "error",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_delay_max",
        "5",
        *build_ffmpeg_header_args(req_headers),
    ]
    if start_sec > 0:
        args.extend(["-ss", f"{start_sec:.2f}"])
    args.extend(
        [
            "-i",
            url,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-crf",
            "24",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-b:a",
            "128k",
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof+faststart",
            "-f",
            "mp4",
            "pipe:1",
        ]
    )
    return args


def normalize_proxy_content_type(raw_ct: str, url: str) -> str:
    ct = (raw_ct or "application/octet-stream").strip()
    low = ct.lower()
    url_clean = (url or "").lower().split("?", 1)[0]
    if (
        "matroska" in low
        or "video/mkv" in low
        or ("application/octet-stream" in low and url_clean.endswith(".mkv"))
    ):
        return "video/webm"
    return ct


def probe_media_duration(url: str, req_headers: dict[str, str]) -> float:
    cached = _DURATION_CACHE.get(url)
    if cached and (time.time() - cached[0]) < _DURATION_TTL:
        return cached[1]
    ffprobe_bin = shutil.which("ffprobe")
    if not ffprobe_bin:
        return 0.0
    args = [
        ffprobe_bin,
        "-v",
        "error",
        *build_ffmpeg_header_args(req_headers),
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        url,
    ]
    try:
        proc = subprocess.run(
            args, capture_output=True, text=True, timeout=6.0, check=False
        )
        val = float((proc.stdout or "").strip() or "0")
        if val > 0:
            _DURATION_CACHE[url] = (time.time(), val)
            return val
    except Exception:
        pass
    return 0.0


def _rewrite_m3u8(text: str, base_url: str, hdrs: dict[str, str]) -> str:
    out_lines: list[str] = []
    for line in text.splitlines():
        s = line.strip()
        if not s:
            out_lines.append(line)
            continue
        if s.startswith("#"):
            def _repl_uri(m: re.Match[str]) -> str:
                abs_u = urllib.parse.urljoin(base_url, m.group(1))
                tok = stream_guard.seal_stream(abs_u, hdrs)
                return f'URI="/api/proxy?t={urllib.parse.quote(tok, safe="")}"'
            out_lines.append(re.sub(r'URI="([^"]+)"', _repl_uri, line))
        else:
            abs_u = urllib.parse.urljoin(base_url, s)
            tok = stream_guard.seal_stream(abs_u, hdrs)
            out_lines.append(f"/api/proxy?t={urllib.parse.quote(tok, safe='')}")
    return "\n".join(out_lines) + "\n"


def _stream_ffmpeg_transcode(url: str, req_headers: dict[str, str], start_sec: float) -> Response:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return jsonify({"error": "ffmpeg is not installed on the server"}), 500
    args = build_ffmpeg_transcode_args(ffmpeg_bin, url, req_headers, start_sec)
    proc = subprocess.Popen(
        args,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=65536,
    )

    def _generate() -> Iterator[bytes]:
        try:
            assert proc.stdout is not None
            while True:
                chunk = proc.stdout.read(65536)
                if not chunk:
                    break
                yield chunk
        finally:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=2)
            except Exception:
                pass

    return Response(
        stream_with_context(_generate()),
        status=200,
        mimetype="video/mp4",
        headers={
            "Cache-Control": "no-store",
            "Accept-Ranges": "none",
            "X-Transcode": "1",
        },
    )


def _safe_upstream_get(
    url: str,
    headers: dict[str, str],
    stream: bool = True,
    timeout: int = 20,
    max_redirects: int = 5,
) -> requests.Response:
    current = url
    for _ in range(max_redirects + 1):
        ok, err = dns_resolver.is_safe_public_http_url(current)
        if not ok:
            raise ValueError(err or "Blocked target URL")
        resp = requests.get(
            current, headers=headers, stream=stream, allow_redirects=False, timeout=timeout
        )
        if resp.status_code in (301, 302, 303, 307, 308) and resp.headers.get("Location"):
            nxt = urllib.parse.urljoin(current, resp.headers["Location"])
            resp.close()
            current = nxt
            continue
        return resp
    raise ValueError("Too many redirects")


@bp.route("/api/proxy")
def api_proxy():
    resolved = _resolve_media_target(
        str(request.args.get("t") or ""),
        str(request.args.get("url") or ""),
        request.args.get("headers"),
    )
    if not resolved:
        return jsonify({"error": "Invalid or missing media token/url"}), 400
    url, extra_hdrs = resolved

    req_headers: dict[str, str] = {"User-Agent": stream_selector.CHROME_UA, "Accept": "*/*"}
    req_headers.update(extra_hdrs)

    if request.args.get("transcode") == "1":
        try:
            start_sec = max(0.0, float(request.args.get("start") or 0))
        except ValueError:
            start_sec = 0.0
        return _stream_ffmpeg_transcode(url, req_headers, start_sec)

    if request.headers.get("Range"):
        req_headers["Range"] = request.headers["Range"]

    try:
        upstream = _safe_upstream_get(url, req_headers, stream=True, timeout=20)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Upstream proxy error: {exc}"}), 502

    raw_ct = upstream.headers.get("Content-Type", "application/octet-stream")
    final_url = upstream.url or url
    if (
        "mpegurl" in raw_ct.lower()
        or final_url.lower().split("?", 1)[0].endswith(".m3u8")
    ):
        text = upstream.text
        upstream.close()
        rewritten = _rewrite_m3u8(text, final_url, extra_hdrs)
        return Response(
            rewritten,
            status=upstream.status_code,
            mimetype="application/vnd.apple.mpegurl",
            headers={"Cache-Control": "no-store"},
        )

    out_ct = normalize_proxy_content_type(raw_ct, final_url)
    resp_headers: dict[str, str] = {
        "Content-Type": out_ct,
        "Accept-Ranges": upstream.headers.get("Accept-Ranges", "bytes"),
        "Cache-Control": "no-store",
    }
    for h in ("Content-Length", "Content-Range"):
        if upstream.headers.get(h):
            resp_headers[h] = upstream.headers[h]

    def _stream_upstream() -> Iterator[bytes]:
        try:
            for chunk in upstream.iter_content(chunk_size=65536):
                if chunk:
                    yield chunk
        finally:
            try:
                upstream.close()
            except Exception:
                pass

    return Response(
        stream_with_context(_stream_upstream()),
        status=upstream.status_code,
        headers=resp_headers,
    )


@bp.route("/api/probe-duration")
def api_probe_duration():
    resolved = _resolve_media_target(
        str(request.args.get("t") or ""),
        str(request.args.get("url") or ""),
        request.args.get("headers"),
    )
    if not resolved:
        return jsonify({"duration": 0})
    url, hdrs = resolved
    req_h = {"User-Agent": stream_selector.CHROME_UA, **hdrs}
    return jsonify({"duration": probe_media_duration(url, req_h)})


@bp.route("/api/stream-token", methods=["POST"])
def api_stream_token():
    data = request.get_json(silent=True) or {}
    url = str(data.get("url") or "").strip()
    ok, err = dns_resolver.is_safe_public_http_url(url)
    if not ok:
        return jsonify({"error": err or "Valid public http(s) url is required"}), 400
    hdrs = data.get("headers") if isinstance(data.get("headers"), dict) else {}
    tok = stream_guard.seal_stream(url, hdrs)
    return jsonify(
        {
            "token": tok,
            "proxy_url": f"/api/proxy?t={urllib.parse.quote(tok, safe='')}",
        }
    )


@bp.route("/api/download")
def api_download():
    resolved = _resolve_media_target(
        str(request.args.get("t") or ""),
        str(request.args.get("url") or ""),
        request.args.get("headers"),
    )
    if not resolved:
        return jsonify({"error": "Invalid download token"}), 400
    url, extra_hdrs = resolved
    filename = re.sub(
        r"[^a-zA-Z0-9._ -]", "_", str(request.args.get("filename") or "video.mp4")
    ).strip() or "video.mp4"

    req_headers = {"User-Agent": stream_selector.CHROME_UA, **extra_hdrs}
    try:
        upstream = _safe_upstream_get(url, req_headers, stream=True, timeout=20)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except Exception as exc:
        return jsonify({"error": f"Download error: {exc}"}), 502
    headers = {
        "Content-Type": upstream.headers.get("Content-Type", "application/octet-stream"),
        "Content-Disposition": f'attachment; filename="{filename}"',
    }
    if upstream.headers.get("Content-Length"):
        headers["Content-Length"] = upstream.headers["Content-Length"]

    def _gen() -> Iterator[bytes]:
        try:
            for chunk in upstream.iter_content(chunk_size=65536):
                if chunk:
                    yield chunk
        finally:
            upstream.close()

    return Response(stream_with_context(_gen()), status=upstream.status_code, headers=headers)


@bp.route("/api/zip/inspect", methods=["GET", "POST"])
def api_zip_inspect():
    data = request.get_json(silent=True) or {} if request.method == "POST" else {}
    tok = str(request.args.get("t") or data.get("t") or data.get("token") or "")
    url = str(request.args.get("url") or data.get("url") or "")
    resolved = _resolve_media_target(tok, url, request.args.get("headers"))
    if not resolved:
        return jsonify({"error": "Valid ZIP token or URL is required"}), 400
    target_url, hdrs = resolved
    try:
        info = remote_zip.inspect_remote_zip(target_url, hdrs)
        sealed_tok = tok or stream_guard.seal_stream(target_url, hdrs)
        for ent in info["entries"]:
            ent["stream_url"] = (
                f"/api/zip/stream?t={urllib.parse.quote(sealed_tok, safe='')}"
                f"&entry={urllib.parse.quote(ent['name'], safe='')}"
            )
        return jsonify(info)
    except Exception as exc:
        return jsonify({"error": str(exc)}), 502


@bp.route("/api/zip/stream")
def api_zip_stream():
    resolved = _resolve_media_target(
        str(request.args.get("t") or ""),
        str(request.args.get("url") or ""),
        request.args.get("headers"),
    )
    entry_name = str(request.args.get("entry") or "").strip()
    if not resolved or not entry_name:
        return jsonify({"error": "token and entry are required"}), 400
    target_url, hdrs = resolved
    try:
        info = remote_zip.inspect_remote_zip(target_url, hdrs)
        entry = next((e for e in info["entries"] if e["name"] == entry_name), None)
        if not entry:
            return jsonify({"error": "ZIP entry not found"}), 404

        size = int(entry["size"])
        range_hdr = request.headers.get("Range", "")
        r_start, r_end = 0, size - 1
        status = 200
        if range_hdr.startswith("bytes=") and int(entry["method"]) == 0:
            part = range_hdr[6:].split(",", 1)[0]
            s_str, e_str = part.split("-", 1)
            r_start = int(s_str) if s_str.isdigit() else 0
            r_end = int(e_str) if e_str.isdigit() else size - 1
            r_end = min(r_end, size - 1)
            status = 206

        ct = "video/webm" if entry_name.lower().endswith(".mkv") else "video/mp4"
        out_headers: dict[str, str] = {"Content-Type": ct, "Cache-Control": "no-store"}
        if status == 206:
            out_headers["Content-Range"] = f"bytes {r_start}-{r_end}/{size}"
            out_headers["Content-Length"] = str(r_end - r_start + 1)
            out_headers["Accept-Ranges"] = "bytes"
        elif int(entry["method"]) == 0:
            out_headers["Content-Length"] = str(size)
            out_headers["Accept-Ranges"] = "bytes"

        return Response(
            stream_with_context(
                remote_zip.stream_zip_entry(target_url, entry, hdrs, r_start, r_end)
            ),
            status=status,
            headers=out_headers,
        )
    except Exception as exc:
        return jsonify({"error": str(exc)}), 502
