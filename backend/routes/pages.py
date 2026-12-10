"""HTML shell page routes, favicon, and signed protected JS bundle route."""

from __future__ import annotations

from pathlib import Path

from flask import Blueprint, Response, render_template, request, send_file

from backend.auth import asset_guard

bp = Blueprint("pages", __name__)
STATIC_DIR = Path(__file__).resolve().parent.parent.parent / "static"


def _render_tab(tab: str):
    return render_template(
        "base.html",
        initial_tab=tab,
        js_token=asset_guard.issue_js_token(),
    )


@bp.route("/")
@bp.route("/home")
def page_home():
    return _render_tab("home")


@bp.route("/live")
@bp.route("/tv")
def page_live():
    return _render_tab("tv")


@bp.route("/movies")
def page_movies():
    return _render_tab("movies")


@bp.route("/history")
@bp.route("/bookmarks")
def page_history():
    return _render_tab("history")


@bp.route("/extensions")
def page_extensions():
    return _render_tab("extensions")


@bp.route("/settings")
def page_settings():
    return _render_tab("settings")


@bp.route("/detail")
def page_detail():
    return _render_tab("detail")


@bp.route("/search")
def page_search():
    return _render_tab("search")


@bp.route("/person")
def page_person():
    return _render_tab("person")


@bp.route("/login")
def page_login():
    return _render_tab("login")


@bp.route("/register")
def page_register():
    return _render_tab("register")


@bp.route("/verify-email")
def page_verify_email():
    return _render_tab("verify-email")


@bp.route("/admin")
def page_admin():
    return _render_tab("admin")


@bp.route("/terms")
def page_terms():
    return _render_tab("terms")


@bp.route("/policy")
@bp.route("/privacy")
def page_policy():
    return _render_tab("policy")


@bp.route("/favicon.ico")
def favicon():
    icon_path = STATIC_DIR / "img" / "app-icon.png"
    if icon_path.exists():
        resp = send_file(icon_path)
        resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
        '<rect width="64" height="64" rx="16" fill="#00897b"/>'
        '<polygon points="24,18 48,32 24,46" fill="#ffffff"/>'
        "</svg>"
    )
    return Response(
        svg,
        mimetype="image/svg+xml",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@bp.route("/assets/bundle/<token>.js")
def protected_js_bundle(token: str):
    if not asset_guard.consume_js_token(request, token):
        return "", 404
    try:
        js_body = asset_guard.get_protected_js()
        return Response(
            js_body,
            mimetype="application/javascript; charset=utf-8",
            headers={
                "Cache-Control": "no-store, no-cache, must-revalidate, private, max-age=0",
                "Pragma": "no-cache",
                "X-Content-Type-Options": "nosniff",
            },
        )
    except Exception as exc:
        return Response(f"// Bundle error: {exc}", status=500, mimetype="application/javascript")
