"""Watch history and bookmarks API routes."""

from __future__ import annotations

from flask import Blueprint, jsonify, request

from backend.auth import security
from backend.core import database

bp = Blueprint("library", __name__)


@bp.route("/api/history", methods=["GET", "POST", "DELETE"])
def api_history():
    owner = security.get_owner_key()
    if request.method == "GET":
        return jsonify({"history": database.list_watch_history(50, owner)})
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        item = database.upsert_watch_history(data, owner)
        return jsonify({"item": item})
    raw_id = request.args.get("id")
    item_id = int(raw_id) if raw_id and raw_id.isdigit() else None
    database.clear_watch_history(item_id, owner)
    return jsonify({"cleared": True})


@bp.route("/api/bookmarks", methods=["GET", "POST"])
def api_bookmarks():
    owner = security.get_owner_key()
    if request.method == "GET":
        return jsonify({"bookmarks": database.list_bookmarks(owner)})
    data = request.get_json(silent=True) or {}
    return jsonify(database.toggle_bookmark(data, owner))
