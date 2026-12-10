"""IPTVMine Pro — Flask application factory."""

from __future__ import annotations

import os
from datetime import timedelta
from pathlib import Path

from flask import Flask, request

from backend.analytics import visitor_tracker
from backend.auth import security, stream_guard
from backend.core import database
from backend.routes import (
    errors,
    library,
    live,
    media,
    movies,
    pages,
    providers,
)
from backend.routes.admin import admin_routes
from backend.routes.auth import auth_routes

ROOT_DIR = Path(__file__).resolve().parent.parent


def create_app() -> Flask:
    database.init_db()
    security.ensure_default_admin()

    app = Flask(
        __name__,
        template_folder=str(ROOT_DIR / "templates"),
        static_folder=str(ROOT_DIR / "static"),
        static_url_path="/static",
    )
    app.secret_key = stream_guard.get_secret_key().decode("utf-8", errors="ignore")
    app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024
    app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=7)
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = os.environ.get("SESSION_SAMESITE", "Lax")

    # Register blueprints
    app.register_blueprint(pages.bp)
    app.register_blueprint(providers.bp)
    app.register_blueprint(live.bp)
    app.register_blueprint(library.bp)
    app.register_blueprint(movies.bp)
    app.register_blueprint(media.bp)
    app.register_blueprint(auth_routes.bp)
    app.register_blueprint(admin_routes.bp)
    errors.register_error_handlers(app)

    @app.after_request
    def _after_request(response):
        try:
            visitor_tracker.record_visit_if_eligible(request, response.status_code)
        except Exception:
            pass
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        return response

    return app
