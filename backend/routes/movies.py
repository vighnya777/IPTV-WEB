"""Movies / Series catalog, metadata, episodes, search, and auto-prioritized MP4 transcode stream resolution."""

from __future__ import annotations

import concurrent.futures
import re
import urllib.parse
from typing import Any, Callable

from flask import Blueprint, jsonify, request

from backend.auth import security, stream_guard
from backend.core import database, imdb_meta, m3u_parser, vega_runner

bp = Blueprint("movies", __name__)


def _transform_link_list(
    link_list: list[Any] | None, fn: Callable[[str], str | None]
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for srv in link_list or []:
        if not isinstance(srv, dict):
            continue
        srv_copy = dict(srv)
        if srv_copy.get("episodesLink"):
            srv_copy["episodesLink"] = fn(str(srv_copy["episodesLink"])) or ""
        if isinstance(srv_copy.get("directLinks"), list):
            new_dls = []
            for dl in srv_copy["directLinks"]:
                if not isinstance(dl, dict):
                    continue
                dl_copy = dict(dl)
                if dl_copy.get("link"):
                    transformed = fn(str(dl_copy["link"]))
                    if transformed is None:
                        continue
                    dl_copy["link"] = transformed
                new_dls.append(dl_copy)
            srv_copy["directLinks"] = new_dls
        out.append(srv_copy)
    return out


def _transform_meta_links(
    meta: dict[str, Any] | None, fn: Callable[[str], str | None]
) -> dict[str, Any] | None:
    if not isinstance(meta, dict):
        return meta
    copy = dict(meta)
    if isinstance(copy.get("linkList"), list):
        copy["linkList"] = _transform_link_list(copy["linkList"], fn)
    return copy


def _seal_episode_list(eps: list[Any] | None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for ep in eps or []:
        if not isinstance(ep, dict):
            continue
        ep_copy = dict(ep)
        if ep_copy.get("link"):
            ep_copy["link"] = stream_guard.seal_ref(str(ep_copy["link"]))
        if isinstance(ep_copy.get("directLinks"), list):
            ep_copy["directLinks"] = [
                {**dl, "link": stream_guard.seal_ref(str(dl["link"]))}
                if isinstance(dl, dict) and dl.get("link")
                else dl
                for dl in ep_copy["directLinks"]
            ]
        out.append(ep_copy)
    return out


def _search_vod_extensions(raw_q: str, owner: str, max_scrapers: int = 12) -> list[dict[str, Any]]:
    matched: list[dict[str, Any]] = []
    vega_providers = database.list_providers("VEGA", True, owner)
    installed = set(database.get_installed_extensions(owner))
    if not vega_providers or not installed or len(raw_q) < 2:
        return matched

    selected_url = database.get_setting("selected_vega_provider", "", owner)
    provider = next((p for p in vega_providers if p["url"] == selected_url), vega_providers[0])
    try:
        manifest = vega_runner.fetch_manifest(provider["url"])
        scrapers = [m for m in manifest if m["value"] in installed][:max_scrapers]
    except Exception:
        scrapers = [{"value": v, "display_name": v} for v in list(installed)[:max_scrapers]]

    def _query_one(scr: dict[str, Any]) -> list[dict[str, Any]]:
        items = vega_runner.search_posts(provider["url"], scr["value"], raw_q, 1, False, owner)
        return [
            {
                "title": it.get("title") or "Untitled",
                "image": it.get("image") or "",
                "link": it["link"],
                "provider_url": provider["url"],
                "scraper_value": scr["value"],
                "scraper_name": scr.get("display_name") or scr["value"],
            }
            for it in (items or [])[:15]
            if isinstance(it, dict) and it.get("link")
        ]

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(6, max(1, len(scrapers)))) as ex:
        futs = [ex.submit(_query_one, s) for s in scrapers]
        for fut in concurrent.futures.as_completed(futs):
            try:
                matched.extend(fut.result())
            except Exception:
                pass
    return matched


@bp.route("/api/movies/home")
def api_movies_home():
    owner = security.get_owner_key()
    force = request.args.get("refresh") == "1"
    vega_providers = database.list_providers("VEGA", True, owner)
    if not vega_providers:
        return jsonify({"rows": [], "scraper": None, "error": "Add a Vega Movies provider in Settings."})

    selected_url = database.get_setting("selected_vega_provider", "", owner)
    provider = next((p for p in vega_providers if p["url"] == selected_url), vega_providers[0])
    installed = set(database.get_installed_extensions(owner))
    if not installed:
        return jsonify(
            {
                "rows": [],
                "scraper": None,
                "error": "Install at least one extension in Settings > Extensions.",
            }
        )

    try:
        manifest = vega_runner.fetch_manifest(provider["url"])
    except Exception as exc:
        return jsonify({"provider_url": provider["url"], "scraper": None, "rows": [], "error": str(exc)})

    installed_scrapers = [m for m in manifest if m["value"] in installed]
    selected_ext = str(
        request.args.get("scraper") or database.get_setting("selected_extension", "", owner) or ""
    ).strip()
    if selected_ext:
        installed_scrapers.sort(key=lambda s: 0 if s["value"] == selected_ext else 1)

    errors: list[str] = []
    for scraper in installed_scrapers:
        try:
            cat_res = vega_runner.get_catalog(provider["url"], scraper["value"], force, owner)
            catalogs = (cat_res.get("catalog") or [])[:4]
            rows = []
            if not catalogs:
                posts = vega_runner.get_posts(provider["url"], scraper["value"], "", 1, force, owner)
                if posts:
                    rows.append({"title": "Featured", "filter": "", "items": posts[:15]})
            else:
                for cat in catalogs:
                    try:
                        posts = vega_runner.get_posts(
                            provider["url"], scraper["value"], cat.get("filter") or "", 1, force, owner
                        )
                        if posts:
                            rows.append(
                                {
                                    "title": cat.get("title") or "Movies",
                                    "filter": cat.get("filter") or "",
                                    "items": posts[:15],
                                }
                            )
                    except Exception:
                        continue
            if rows:
                return jsonify({"provider_url": provider["url"], "scraper": scraper, "rows": rows})
        except Exception as exc:
            errors.append(f"{scraper['display_name']}: {exc}")

    return jsonify(
        {
            "provider_url": provider["url"],
            "scraper": installed_scrapers[0] if installed_scrapers else None,
            "rows": [],
            "error": "; ".join(errors) or "No content returned by installed extensions.",
        }
    )


@bp.route("/api/movies/catalog")
def api_movies_catalog():
    provider_url = str(request.args.get("provider_url") or "").strip()
    scraper = str(request.args.get("scraper") or "").strip()
    if not provider_url or not scraper:
        return jsonify({"error": "provider_url and scraper are required"}), 400
    try:
        out = vega_runner.get_catalog(
            provider_url, scraper, request.args.get("refresh") == "1", security.get_owner_key()
        )
        return jsonify(out)
    except Exception as exc:
        return jsonify({"catalog": [], "genres": [], "error": str(exc)}), 502


@bp.route("/api/movies/posts")
def api_movies_posts():
    provider_url = str(request.args.get("provider_url") or "").strip()
    scraper = str(request.args.get("scraper") or "").strip()
    filter_str = str(request.args.get("filter") or "")
    page = int(request.args.get("page") or 1)
    if not provider_url or not scraper:
        return jsonify({"error": "provider_url and scraper are required"}), 400
    try:
        items = vega_runner.get_posts(
            provider_url,
            scraper,
            filter_str,
            page,
            request.args.get("refresh") == "1",
            security.get_owner_key(),
        )
        return jsonify({"items": items, "page": page})
    except Exception as exc:
        return jsonify({"items": [], "error": str(exc)}), 502


@bp.route("/api/movies/search")
def api_movies_search():
    provider_url = str(request.args.get("provider_url") or "").strip()
    scraper = str(request.args.get("scraper") or "").strip()
    q = str(request.args.get("q") or "").strip()
    page = int(request.args.get("page") or 1)
    if not provider_url or not scraper or not q:
        return jsonify({"items": []})
    try:
        items = vega_runner.search_posts(
            provider_url, scraper, q, page, False, security.get_owner_key()
        )
        return jsonify({"items": items})
    except Exception as exc:
        return jsonify({"items": [], "error": str(exc)}), 502


@bp.route("/api/movies/meta")
def api_movies_meta():
    provider_url = str(request.args.get("provider_url") or "").strip()
    scraper = str(request.args.get("scraper") or "").strip()
    link = str(request.args.get("link") or "").strip()
    fallback_title = str(request.args.get("title") or "").strip()
    if not provider_url or not scraper or not link:
        return jsonify({"error": "provider_url, scraper, and link are required"}), 400
    try:
        meta = vega_runner.get_meta(
            provider_url,
            scraper,
            link,
            request.args.get("refresh") == "1",
            security.get_owner_key(),
        )
        meta = imdb_meta.enrich_meta(meta, fallback_title)
        return jsonify({"meta": _transform_meta_links(meta, stream_guard.seal_ref)})
    except Exception as exc:
        return jsonify({"meta": {}, "error": str(exc)}), 502


@bp.route("/api/movies/episodes")
def api_movies_episodes():
    provider_url = str(request.args.get("provider_url") or "").strip()
    scraper = str(request.args.get("scraper") or "").strip()
    raw_url = str(request.args.get("url") or "").strip()
    if not provider_url or not scraper or not raw_url:
        return jsonify({"episodes": []})
    url = stream_guard.unseal_ref(raw_url)
    if not url:
        return jsonify({"episodes": [], "error": "Invalid source token"}), 400
    try:
        eps = vega_runner.get_episodes(
            provider_url,
            scraper,
            url,
            request.args.get("refresh") == "1",
            security.get_owner_key(),
        )
        return jsonify({"episodes": _seal_episode_list(eps)})
    except Exception as exc:
        return jsonify({"episodes": [], "error": str(exc)}), 502


@bp.route("/api/movies/resolve-stream", methods=["POST"])
def api_resolve_stream():
    data = request.get_json(silent=True) or {}
    provider_url = str(data.get("provider_url") or "").strip()
    scraper = str(data.get("scraper") or "").strip()
    raw_link = str(data.get("link") or "").strip()
    media_type = str(data.get("type") or "movie")
    meta = _transform_meta_links(data.get("meta"), stream_guard.unseal_ref)
    item_title = str(data.get("title") or "").strip()
    movie_title = str(data.get("movie_title") or "").strip()
    season_title = str(data.get("season_title") or "").strip()

    if not provider_url or not scraper or not raw_link:
        return jsonify({"error": "provider_url, scraper, and link are required"}), 400
    link = stream_guard.unseal_ref(raw_link)
    if not link:
        return jsonify({"error": "Invalid or expired source token"}), 400

    try:
        result = vega_runner.resolve_with_auto_fallback(
            repo_url=provider_url,
            scraper_value=scraper,
            initial_link=link,
            media_type=media_type,
            meta=meta,
            item_title=item_title,
            movie_title=movie_title,
            season_title=season_title,
            owner_key=security.get_owner_key(),
        )

        primary_tc: dict[str, Any] | None = None
        for s in result.get("streams") or []:
            if not isinstance(s, dict):
                continue
            stream_url = str(s.get("link") or "").strip()
            if stream_url.lower().startswith(("http://", "https://")):
                is_hls = ".m3u8" in stream_url.lower() or str(s.get("type") or "").lower() == "m3u8"
                is_zip = bool(s.get("is_zip_pack")) or ".zip" in stream_url.lower().split("?", 1)[0]
                tok = stream_guard.seal_stream(stream_url, s.get("headers") or {})
                s["token"] = tok
                s["link"] = f"/api/proxy?t={urllib.parse.quote(tok, safe='')}"
                s["alreadyProxied"] = True
                if is_hls:
                    s["is_hls"] = True
                if is_zip:
                    s["is_zip_pack"] = True
                s.pop("headers", None)

                if primary_tc is None and not is_hls and not is_zip:
                    is_mkv = (
                        bool(s.get("is_mkv"))
                        or str(s.get("type") or "").lower() == "mkv"
                        or stream_url.lower().split("?", 1)[0].endswith(".mkv")
                    )
                    if s.get("needs_transcode") or is_mkv:
                        primary_tc = s

        if primary_tc and isinstance(result.get("streams"), list):
            tc_stream = {
                "server": f"Browser Compatible (MP4) • {primary_tc.get('server') or 'Direct'}",
                "link": f"{primary_tc['link']}&transcode=1",
                "token": primary_tc["token"],
                "type": "mp4",
                "quality": primary_tc.get("quality") or "",
                "size_bytes": primary_tc.get("size_bytes"),
                "alreadyProxied": True,
                "is_transcode": True,
                "codec_hint": primary_tc.get("codec_hint") or "",
            }
            if primary_tc.get("needs_transcode"):
                result["streams"].insert(0, tc_stream)
            else:
                result["streams"].insert(1, tc_stream)

        return jsonify(result)
    except Exception as exc:
        return jsonify({"streams": [], "error": str(exc)}), 502


@bp.route("/api/search")
def api_global_search():
    owner = security.get_owner_key()
    raw_q = str(request.args.get("q") or "").strip()
    q = raw_q.lower()
    if not q:
        return jsonify({"movies": [], "channels": [], "videos": [], "history": [], "bookmarks": []})

    matched_movies = _search_vod_extensions(raw_q, owner)
    matched_channels = []
    for prov in database.list_providers("IPTV", True, owner):
        try:
            for c in m3u_parser.fetch_m3u_channels(
                prov["url"], prov["name"], prov.get("user_agent") or ""
            ):
                if q in str(c.get("name") or "").lower() or q in str(c.get("group") or "").lower():
                    matched_channels.append(c)
        except Exception:
            continue

    videos = [
        p for p in database.list_providers("VIDEO", True, owner) if q in p["name"].lower()
    ]
    hist = [
        h for h in database.list_watch_history(50, owner) if q in h["title"].lower()
    ]
    bms = [
        b for b in database.list_bookmarks(owner) if q in b["title"].lower()
    ]
    return jsonify(
        {
            "movies": matched_movies[:120],
            "channels": matched_channels[:40],
            "videos": videos[:20],
            "history": hist[:20],
            "bookmarks": bms[:20],
        }
    )


@bp.route("/api/movies/trailer")
def api_movies_trailer():
    title = str(request.args.get("title") or "").strip()
    year = str(request.args.get("year") or "").strip()
    if not title:
        return jsonify({"trailerId": ""})
    vid = imdb_meta.search_youtube_trailer(title, year)
    return jsonify(
        {
            "trailerId": vid,
            "embedUrl": f"https://www.youtube-nocookie.com/embed/{vid}?rel=0" if vid else "",
            "watchUrl": f"https://www.youtube.com/watch?v={vid}" if vid else "",
        }
    )


@bp.route("/api/movies/person")
def api_movies_person():
    name = str(request.args.get("name") or "").strip()
    role = str(request.args.get("role") or "").strip()
    if not name:
        return jsonify({"error": "name is required"}), 400
    return jsonify({"person": imdb_meta.fetch_person_info(name, role)})


@bp.route("/api/movies/credit-detail")
def api_movies_credit_detail():
    title = str(request.args.get("title") or "").strip()
    imdb_id = str(request.args.get("imdb_id") or "").strip()
    media_type = str(request.args.get("type") or "movie").strip()
    year = str(request.args.get("year") or "").strip()
    if not title and not imdb_id:
        return jsonify({"error": "title or imdb_id is required"}), 400

    owner = security.get_owner_key()
    candidates = _search_vod_extensions(title, owner) if title else []
    if candidates:
        norm = lambda s: re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()
        target_norm = norm(title)

        def _score(item: dict[str, Any]) -> tuple[int, int, int]:
            t_raw = str(item.get("title") or "").lower()
            t_clean = norm(re.sub(r"\b(19|20)\d{2}\b.*$", "", t_raw))
            exact = 1 if (t_clean == target_norm or norm(t_raw).startswith(target_norm)) else 0
            contains = 1 if (target_norm and target_norm in norm(t_raw)) else 0
            yr_hit = 1 if (year and year in t_raw) else 0
            return (exact, yr_hit, contains)

        candidates.sort(key=_score, reverse=True)
        best = candidates[0]
        bs = _score(best)
        if bs[0] or bs[2]:
            return jsonify(
                {
                    "match": {
                        "title": best["title"],
                        "image": best.get("image") or "",
                        "link": best["link"],
                        "providerUrl": best["provider_url"],
                        "scraperValue": best["scraper_value"],
                    }
                }
            )

    meta = imdb_meta.enrich_meta(
        {"title": title, "imdbId": imdb_id, "type": media_type, "year": year, "linkList": []},
        title,
    )
    return jsonify({"meta": meta})
