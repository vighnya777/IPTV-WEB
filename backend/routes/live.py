"""Live IPTV channel listing, favorites, custom groups, and hidden channels routes."""

from __future__ import annotations

from flask import Blueprint, jsonify, request

from backend.auth import security
from backend.core import database, m3u_parser

bp = Blueprint("live", __name__)


@bp.route("/api/channels")
def api_channels():
    owner = security.get_owner_key()
    force = request.args.get("refresh") == "1"
    group_filter = str(request.args.get("group") or "").strip()
    q = str(request.args.get("q") or "").strip().lower()

    iptv_providers = database.list_providers("IPTV", True, owner)
    all_channels = []
    errors = []
    for prov in iptv_providers:
        try:
            chs = m3u_parser.fetch_m3u_channels(
                prov["url"], prov["name"], prov.get("user_agent") or "", force
            )
            all_channels.extend(chs)
        except Exception as exc:
            errors.append({"provider": prov["name"], "error": str(exc)})

    hidden_urls = {h["url"] for h in database.list_hidden_channels(owner)}
    if request.args.get("include_hidden") != "1":
        all_channels = [c for c in all_channels if c.get("url") not in hidden_urls]

    groups = sorted({c.get("group", "Uncategorized") for c in all_channels})
    filtered = all_channels
    if group_filter and group_filter != "All":
        filtered = [c for c in filtered if c.get("group") == group_filter]
    if q:
        filtered = [
            c
            for c in filtered
            if q in str(c.get("name") or "").lower()
            or q in str(c.get("group") or "").lower()
        ]
    return jsonify(
        {
            "channels": filtered[:500],
            "total": len(filtered),
            "groups": groups,
            "errors": errors,
        }
    )


@bp.route("/api/favorites", methods=["GET", "POST"])
def api_favorites():
    owner = security.get_owner_key()
    if request.method == "GET":
        return jsonify({"favorites": database.list_channel_favorites(owner)})
    data = request.get_json(silent=True) or {}
    return jsonify(database.toggle_channel_favorite(data, owner))


@bp.route("/api/favorites/reorder", methods=["POST"])
def api_favorites_reorder():
    owner = security.get_owner_key()
    urls = (request.get_json(silent=True) or {}).get("urls")
    if isinstance(urls, list):
        database.reorder_channel_favorites([str(u) for u in urls], owner)
    return jsonify({"favorites": database.list_channel_favorites(owner)})


@bp.route("/api/custom-groups", methods=["GET", "POST"])
def api_custom_groups():
    owner = security.get_owner_key()
    if request.method == "GET":
        return jsonify({"groups": database.list_custom_groups(owner)})
    name = str((request.get_json(silent=True) or {}).get("name") or "").strip()
    if not name:
        return jsonify({"error": "Group name is required"}), 400
    grp = database.create_custom_group(name, owner)
    return jsonify({"group": grp}), 201


@bp.route("/api/custom-groups/<int:group_id>", methods=["DELETE"])
def api_delete_custom_group(group_id: int):
    return jsonify(
        {"deleted": database.delete_custom_group(group_id, security.get_owner_key())}
    )


@bp.route("/api/custom-groups/<int:group_id>/channels", methods=["POST"])
def api_custom_group_channels(group_id: int):
    data = request.get_json(silent=True) or {}
    ch = data.get("channel") if isinstance(data.get("channel"), dict) else {}
    member = bool(data.get("member", True))
    return jsonify(
        database.set_channel_in_custom_group(
            group_id, ch, member, security.get_owner_key()
        )
    )


@bp.route("/api/channels/hidden", methods=["GET", "POST"])
def api_hidden_channels():
    owner = security.get_owner_key()
    if request.method == "GET":
        return jsonify({"hidden": database.list_hidden_channels(owner)})
    data = request.get_json(silent=True) or {}
    return jsonify(
        database.set_channel_hidden(
            str(data.get("url") or "").strip(),
            bool(data.get("hidden", True)),
            str(data.get("name") or "").strip(),
            owner,
        )
    )
