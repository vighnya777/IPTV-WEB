"""Health, settings, DNS, providers, M3U upload, extensions, and backup/restore routes."""

from __future__ import annotations

import re
import shutil
from pathlib import Path

from flask import Blueprint, jsonify, request

from backend.auth import security
from backend.core import database, dns_resolver, m3u_parser, vega_runner

bp = Blueprint("providers", __name__)
ROOT_DIR = Path(__file__).resolve().parent.parent.parent


@bp.route("/api/health")
def api_health():
    return jsonify(
        {
            "status": "ok",
            "app": "IPTVMine Pro Web",
            "version": "2.6.1-python",
            "node_available": bool(vega_runner.find_node_binary()),
            "ffmpeg_available": bool(shutil.which("ffmpeg")),
        }
    )


@bp.route("/api/stats")
def api_stats():
    owner = security.get_owner_key()
    return jsonify(
        {
            "providers": len(database.list_providers(None, True, owner)),
            "favorites": len(database.list_channel_favorites(owner)),
            "history": len(database.list_watch_history(100, owner)),
            "bookmarks": len(database.list_bookmarks(owner)),
            "extensions": len(database.get_installed_extensions(owner)),
        }
    )


@bp.route("/api/settings", methods=["GET", "POST"])
def api_settings():
    owner = security.get_owner_key()
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        if isinstance(data, dict):
            for k, v in data.items():
                if str(k) in database.INTERNAL_SETTING_KEYS:
                    continue
                database.set_setting(str(k), str(v), owner)
            if "dns_mode" in data or "custom_doh_url" in data:
                dns_resolver.clear_dns_cache()
    return jsonify({"settings": database.get_all_settings(owner)})


@bp.route("/api/dns", methods=["GET", "POST"])
def api_dns():
    owner = security.get_owner_key()
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        if "mode" in data:
            database.set_setting("dns_mode", str(data["mode"]), owner)
        if "custom_url" in data:
            database.set_setting("custom_doh_url", str(data["custom_url"]), owner)
        dns_resolver.clear_dns_cache()
    return jsonify(
        {
            "mode": database.get_setting("dns_mode", "cloudflare", owner),
            "custom_url": database.get_setting("custom_doh_url", "", owner),
            "modes": list(dns_resolver.DOH_MODES.values()),
        }
    )


@bp.route("/api/dns/test", methods=["POST"])
def api_dns_test():
    owner = security.get_owner_key()
    data = request.get_json(silent=True) or {}
    mode = str(data.get("mode") or database.get_setting("dns_mode", "cloudflare", owner))
    custom_url = str(
        data.get("custom_url") or database.get_setting("custom_doh_url", "", owner)
    )
    return jsonify(dns_resolver.test_dns(mode, custom_url))


@bp.route("/api/providers", methods=["GET", "POST"])
def api_providers():
    owner = security.get_owner_key()
    if request.method == "GET":
        ptype = request.args.get("type") or None
        return jsonify({"providers": database.list_providers(ptype, False, owner)})

    data = request.get_json(silent=True) or {}
    url = str(data.get("url") or "").strip()
    if not url:
        return jsonify({"error": "Provider URL is required"}), 400
    if url.lower().startswith("file:"):
        return jsonify({"error": "file:// provider URLs cannot be added directly; upload an M3U file instead"}), 400
    name = (
        str(data.get("name") or "").strip()
        or ([p for p in url.split("/") if p][-1] if "/" in url else "Provider")
    )
    ptype = str(data.get("type") or "").strip().upper()
    if not ptype:
        low = url.lower()
        if any(ext in low for ext in (".m3u", ".m3u8", "playlist", "iptv")):
            ptype = "IPTV"
        elif any(ext in low for ext in (".mp4", ".mkv", ".webm", ".ts")):
            ptype = "VIDEO"
        else:
            ptype = "VEGA"
    prov = database.add_provider(
        name, url, ptype, str(data.get("user_agent") or ""), owner
    )
    m3u_parser.clear_playlist_cache()
    vega_runner.clear_api_cache()
    return jsonify({"provider": prov}), 201


@bp.route("/api/providers/<int:provider_id>", methods=["PATCH", "DELETE"])
def api_provider_item(provider_id: int):
    owner = security.get_owner_key()
    if request.method == "DELETE":
        ok = database.delete_provider(provider_id, owner)
        m3u_parser.clear_playlist_cache()
        vega_runner.clear_api_cache()
        return jsonify({"deleted": ok})

    data = request.get_json(silent=True) or {}
    updated = database.update_provider(provider_id, data, owner)
    m3u_parser.clear_playlist_cache()
    vega_runner.clear_api_cache()
    if not updated:
        return jsonify({"error": "Provider not found"}), 404
    return jsonify({"provider": updated})


@bp.route("/api/providers/upload-m3u", methods=["POST"])
def api_upload_m3u():
    file = request.files.get("file")
    name = str(request.form.get("name") or "").strip()
    if not file or not file.filename:
        return jsonify({"error": "Select an .m3u or .m3u8 file"}), 400
    upload_dir = ROOT_DIR / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)
    safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", file.filename)
    saved_path = upload_dir / safe_name
    file.save(str(saved_path))
    prov = database.add_provider(
        name or safe_name,
        f"file://{saved_path}",
        "IPTV",
        "",
        security.get_owner_key(),
    )
    m3u_parser.clear_playlist_cache()
    return jsonify({"provider": prov}), 201


@bp.route("/api/extensions", methods=["GET", "POST"])
def api_extensions():
    owner = security.get_owner_key()
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        value = str(data.get("value") or "").strip()
        if not value:
            return jsonify({"error": "Extension value is required"}), 400
        installed = bool(data.get("installed", True))
        display_name = str(data.get("display_name") or "").strip()
        database.set_extension_installed(value, installed, display_name, owner)
        vega_runner.clear_api_cache()
        return jsonify({"installed": database.get_installed_extensions(owner)})

    vega_providers = database.list_providers("VEGA", True, owner)
    selected_url = (
        str(request.args.get("provider_url") or "").strip()
        or database.get_setting("selected_vega_provider", "", owner)
    )
    if not selected_url and vega_providers:
        selected_url = vega_providers[0]["url"]

    installed_set = set(database.get_installed_extensions(owner))
    manifest = []
    error = None
    if selected_url:
        try:
            raw = vega_runner.fetch_manifest(
                selected_url, request.args.get("refresh") == "1"
            )
            manifest = [{**it, "installed": it["value"] in installed_set} for it in raw]
        except Exception as exc:
            error = str(exc)

    return jsonify(
        {
            "provider_url": selected_url,
            "providers": vega_providers,
            "installed_values": sorted(installed_set),
            "extensions": manifest,
            "error": error,
        }
    )


@bp.route("/api/backup/export")
def api_backup_export():
    return jsonify(database.export_backup(security.get_owner_key()))


@bp.route("/api/backup/import", methods=["POST"])
def api_backup_import():
    data = request.get_json(silent=True) or {}
    counts = database.import_backup(data, security.get_owner_key())
    m3u_parser.clear_playlist_cache()
    vega_runner.clear_api_cache()
    return jsonify({"imported": counts})
