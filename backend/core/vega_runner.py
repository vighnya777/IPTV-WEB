import json
import os
import re
import shutil
import subprocess
import time
import requests

from . import database
from .stream_selector import filter_and_rank_playable

CHROME_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

_EXEC_SCRIPT = os.path.join(os.path.dirname(__file__), "vega_exec.mjs")
_file_cache: dict[str, tuple[str, float]] = {}
_base_urls_cache: dict[str, str] = {}
_base_urls_fetched_at: float = 0.0
_manifest_cache: dict[str, tuple[list[dict], float]] = {}
_api_result_cache: dict[str, tuple[object, float]] = {}
API_CACHE_TTL = 600.0  # 10 minutes


def _cache_get(key: str, ttl: float = API_CACHE_TTL):
    entry = _api_result_cache.get(key)
    if entry and (time.time() - entry[1]) < ttl:
        return entry[0]
    return None


MAX_API_CACHE_ENTRIES = 500

def _cache_set(key: str, value):
    if value:
        if len(_api_result_cache) >= MAX_API_CACHE_ENTRIES:
            oldest_key = next(iter(_api_result_cache))
            _api_result_cache.pop(oldest_key, None)
        _api_result_cache[key] = (value, time.time())
    return value


def clear_api_cache():
    _api_result_cache.clear()

FILE_TTL = 6 * 3600.0
BASE_URL_TTL = 900.0
MANIFEST_TTL = 600.0


def resolve_vega_repo_url(raw: str, default_author: str = "vega-org") -> str:
    """Exact Python port of Android VegaCookieUtils.resolveVegaRepoUrl."""
    import urllib.parse

    trimmed = (raw or "").strip().rstrip("/")
    if not trimmed:
        return ""

    low = trimmed.lower()
    if not low.startswith(("http://", "https://")):
        if low.startswith((
            "github.com/",
            "raw.githubusercontent.com/",
            "codeberg.org/",
            "gitlab.com/",
            "bitbucket.org/",
        )):
            trimmed = "https://" + trimmed
            low = trimmed.lower()

    def normalize_author(author: str) -> str:
        return default_author if author.lower() == "vega" else author

    if low.startswith(("http://", "https://")):
        parsed = urllib.parse.urlparse(trimmed)
        host = (parsed.hostname or "").lower().removeprefix("www.")
        segments = [seg for seg in (parsed.path or "").split("/") if seg]
        if segments and segments[-1].lower() == "manifest.json":
            segments.pop()

        if host == "github.com" and len(segments) >= 2:
            owner = normalize_author(segments[0])
            repo = segments[1].removesuffix(".git")
            branch = segments[3] if (len(segments) >= 4 and segments[2] in ("tree", "blob")) else "main"
            return f"https://raw.githubusercontent.com/{owner}/{repo}/refs/heads/{branch}"

        if host == "raw.githubusercontent.com" and len(segments) >= 3:
            owner = normalize_author(segments[0])
            repo = segments[1]
            rest = segments[2:]
            if len(rest) >= 3 and rest[0] == "refs" and rest[1] == "heads":
                return f"https://raw.githubusercontent.com/{owner}/{repo}/refs/heads/{'/'.join(rest[2:])}"
            return f"https://raw.githubusercontent.com/{owner}/{repo}/{'/'.join(rest)}"

        if host == "codeberg.org" and len(segments) >= 2:
            owner, repo = segments[0], segments[1].removesuffix(".git")
            branch = segments[4] if (len(segments) >= 5 and segments[2] in ("raw", "src") and segments[3] == "branch") else "main"
            return f"https://codeberg.org/{owner}/{repo}/raw/branch/{branch}"

        if host == "gitlab.com" and len(segments) >= 2:
            owner, repo = segments[0], segments[1].removesuffix(".git")
            branch = segments[4] if (len(segments) >= 5 and segments[2] == "-" and segments[3] in ("raw", "tree", "blob")) else "main"
            return f"https://gitlab.com/{owner}/{repo}/-/raw/{branch}"

        if host == "bitbucket.org" and len(segments) >= 2:
            owner, repo = segments[0], segments[1].removesuffix(".git")
            branch = segments[3] if (len(segments) >= 4 and segments[2] in ("raw", "src")) else "main"
            return f"https://bitbucket.org/{owner}/{repo}/raw/{branch}"

        clean = trimmed.split("?")[0].split("#")[0]
        if clean.lower().endswith("/manifest.json"):
            clean = clean[:-len("/manifest.json")]
        return clean.rstrip("/")

    # Handle shorthand: "vega-org", "@vega-org", "vega", "@vega", or "owner/repo"
    shorthand = trimmed.lstrip("@").strip()
    if "/" in shorthand:
        parts = [p for p in shorthand.split("/") if p]
        if len(parts) >= 2:
            owner = normalize_author(parts[0])
            repo = parts[1].removesuffix(".git")
            return f"https://raw.githubusercontent.com/{owner}/{repo}/refs/heads/main"
    clean_author = normalize_author(shorthand)
    return f"https://raw.githubusercontent.com/{clean_author}/vega-providers/refs/heads/main"


def to_jsdelivr_mirror(raw_github_url: str) -> str | None:
    m = re.match(
        r"^https?://raw\.githubusercontent\.com/([^/]+)/([^/]+)/(?:refs/heads/)?([^/]+)/?$",
        (raw_github_url or "").strip().rstrip("/"),
        re.I,
    )
    if not m:
        return None
    owner, repo, branch = m.groups()
    return f"https://cdn.jsdelivr.net/gh/{owner}/{repo}@{branch}"


def build_repo_urls(repo_url: str) -> list[str]:
    resolved = resolve_vega_repo_url(repo_url)
    if not resolved:
        return []
    clean_root = resolved.rsplit("/", 1)[0] if resolved.lower().split("?")[0].endswith(".json") else resolved
    out = []
    for candidate in (clean_root, to_jsdelivr_mirror(clean_root)):
        if candidate and candidate not in out:
            out.append(candidate)
    return out


def _http_get_text(url: str, timeout: float = 15.0) -> str:
    now = time.time()
    cached = _file_cache.get(url)
    if cached and (now - cached[1]) < FILE_TTL:
        return cached[0]
    resp = requests.get(url, headers={"User-Agent": CHROME_UA, "Accept": "*/*"}, timeout=timeout)
    resp.raise_for_status()
    resp.encoding = "utf-8"
    text = resp.text
    if text.strip():
        _file_cache[url] = (text, now)
    return text


def ensure_base_urls(repo_url: str = "") -> dict[str, str]:
    global _base_urls_fetched_at
    now = time.time()
    if _base_urls_cache and (now - _base_urls_fetched_at) < BASE_URL_TTL:
        return dict(_base_urls_cache)

    vega_urls = []
    if repo_url:
        vega_urls.append(repo_url)
    for p in database.list_providers(ptype="VEGA", enabled_only=True):
        if p["url"] not in vega_urls:
            vega_urls.append(p["url"])

    sources = []
    for raw in vega_urls:
        low = raw.lower().split("?")[0]
        if low.endswith(".json"):
            sources.append(raw)
        else:
            for root in build_repo_urls(raw):
                for fname in ("urls.json", "modflix.json", "movies.json"):
                    sources.append(f"{root}/{fname}")

    for src in sources:
        try:
            text = _http_get_text(src, timeout=10.0)
            data = json.loads(text)
            if isinstance(data, dict):
                found = 0
                for k, v in data.items():
                    if isinstance(v, dict) and v.get("url"):
                        _base_urls_cache[k] = str(v["url"]).strip()
                        if v.get("name"):
                            _base_urls_cache.setdefault(str(v["name"]).strip(), str(v["url"]).strip())
                        found += 1
                    elif isinstance(v, str) and v.startswith(("http://", "https://")):
                        _base_urls_cache[k] = v.strip()
                        found += 1
                if found:
                    _base_urls_fetched_at = now
                    break
        except Exception:
            continue

    return dict(_base_urls_cache)


def _split_url_and_headers(raw_url: str) -> tuple[str, dict[str, str]]:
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


def _normalize_manifest_entries(data: list) -> list[dict]:
    normalized = []
    for item in data:
        if not isinstance(item, dict) or not item.get("value"):
            continue
        normalized.append(
            {
                "value": str(item.get("value", "")),
                "display_name": str(item.get("display_name") or item.get("name") or item.get("value")),
                "version": str(item.get("version", "1.0")),
                "icon": str(item.get("icon", "")),
                "type": str(item.get("type", "global")),
                "disabled": bool(item.get("disabled", False)),
            }
        )
    return normalized


def _manifest_from_scraper_map(repo_url: str, data: dict) -> list[dict]:
    entries = {}
    for k, v in data.items():
        if isinstance(v, dict) and v.get("url"):
            u = str(v["url"]).strip()
            _base_urls_cache[k] = u
            if v.get("name"):
                _base_urls_cache.setdefault(str(v["name"]).strip(), u)
            entries[k] = str(v.get("name") or k).strip()
        elif isinstance(v, str) and v.startswith(("http://", "https://")):
            _base_urls_cache[k] = v.strip()
            entries[k] = k
    if not entries:
        return []
    global _base_urls_fetched_at
    _base_urls_fetched_at = time.time()

    base_manifest: list[dict] = []
    for root in build_repo_urls(repo_url):
        try:
            m_data = json.loads(_http_get_text(f"{root}/manifest.json", timeout=10.0))
            if isinstance(m_data, list):
                base_manifest = _normalize_manifest_entries(m_data)
                break
        except Exception:
            continue

    by_key = {m["value"].lower(): m for m in base_manifest}
    out = []
    for key, name in entries.items():
        hit = by_key.get(key.lower())
        if hit:
            out.append({**hit, "display_name": name or hit["display_name"]})
        else:
            out.append({
                "value": key,
                "display_name": name or key,
                "version": "1.0",
                "icon": "",
                "type": "global",
                "disabled": False,
            })
    return out


def fetch_manifest(repo_url: str, force_refresh: bool = False) -> list[dict]:
    now = time.time()
    if not force_refresh and repo_url in _manifest_cache and (now - _manifest_cache[repo_url][1]) < MANIFEST_TTL:
        return _manifest_cache[repo_url][0]

    low = repo_url.lower().split("?")[0]
    urls_to_try = []
    if low.endswith(".json"):
        urls_to_try.append(repo_url)
        mirror = to_jsdelivr_mirror(repo_url)
        if mirror:
            urls_to_try.append(mirror)
    for root in build_repo_urls(repo_url):
        u = f"{root}/manifest.json"
        if u not in urls_to_try:
            urls_to_try.append(u)

    last_err = None
    for u in urls_to_try:
        try:
            text = _http_get_text(u, timeout=15.0)
            data = json.loads(text)
            if isinstance(data, list) and data:
                normalized = _normalize_manifest_entries(data)
                _manifest_cache[repo_url] = (normalized, now)
                return normalized
            if isinstance(data, dict) and data:
                mapped = _manifest_from_scraper_map(repo_url, data)
                if mapped:
                    _manifest_cache[repo_url] = (mapped, now)
                    return mapped
        except Exception as exc:
            last_err = exc
            continue
    if last_err:
        raise RuntimeError(f"Failed to fetch manifest.json from {urls_to_try[0]}: {last_err}")
    return []



def _apply_android_scraper_patches(provider_value: str, mod_name: str, js: str) -> str:
    """Ports critical runtime patches from Android VegaProviderRunner.kt so Vega, HDHub4u, etc. work reliably."""
    pv = (provider_value or "").lower()
    if pv == "vega" and mod_name == "meta":
        js = js.replace(
            'let title=$("h1.post-title").text().trim();',
            'let title=$("h1.entry-title, h1.post-title, h1.title, .entry-title, h1").first().text().trim();',
        )
        js = js.replace("return list.each((index,element)=>{", "if(list){list.each((index,element)=>{")
        js = js.replace(
            "}),{title:title,synopsis:synopsis,image:image,imdbId:imdbId,type:type,linkList:links}",
            "});}return {title:title,synopsis:synopsis,image:image,imdbId:imdbId,type:type,linkList:links}",
        )
    if mod_name == "stream":
        js = js.replace(
            'if(!openWebView)throw console.log(`hubcloudExtractor: 403 Forbidden for ${link}, but openWebView solver is not available!`),error',
            "if(!openWebView){return streamLinks}",
        )
        js = js.replace(
            "if(403!==(null==(_b=error.response)?void 0:_b.status)||!openWebView)throw error",
            "if(403!==(null==(_b=error.response)?void 0:_b.status)){throw error}",
        )
        stale_prefix = 'headers.Cookie||(headers.Cookie="ext_name=ojplmecpdpgccookcobabopnaifgidhf'
        while stale_prefix in js:
            start = js.index(stale_prefix)
            end = js.find('")', start + len(stale_prefix))
            if end == -1:
                break
            js = js[:start] + 'headers.Cookie=(headers.Cookie||"")' + js[end + 2:]
        js = js.replace(
            'const baseUrl=link.split("/").slice(0,3).join("/"),streamLinks=[],openWebView=null==providerContext?void 0:providerContext.openWebView',
            'const baseUrl=link.split("/").slice(0,3).join("/"),streamLinks=[],openWebView=(null==providerContext?void 0:providerContext.openWebView)||null',
        )
        js = js.replace(
            'throwProviderError("HubCloud",`extract ${link}`,error)',
            "console.warn('HubCloud extract failed:',error&&error.message||error);return[]",
        )
        js = js.replace(
            'newLink.includes("?link=")&&(newLink=newLink.split("?link=")[1]||newLink)',
            'newLink.includes("?link=")&&(newLink=decodeURIComponent(newLink.split("?link=")[1]||newLink))',
        )
        js = js.replace(
            'const runner=new Function("navigator","window","document","location",`${code}\\nreturn generateWT;`)',
            'let runner;try{runner=new Function("navigator","window","document","location",`${code}\\nreturn generateWT;`)}catch(e){return accountToken=>accountToken}',
        )
        js = js.replace(
            'throwProviderError("Vega","stream",error)',
            "console.warn('Vega stream error:',error&&error.message||error);return[]",
        )
        js = re.sub(r"Date\.now\(\)\s*-\s*startTime\s*<\s*45e3", "Date.now() - startTime < 15e3", js)
    if pv in ("hdhub", "hdhub4u") and mod_name == "meta":
        js = js.replace(
            'container=$(".page-body")',
            'container=$(".entry-content, .post-inner, .post-content, .page-body, .page-content, article, #content")',
        )
        js = js.replace(
            'title=container.find(\'h2[data-ved="2ahUKEwjL0NrBk4vnAhWlH7cAHRCeAlwQ3B0oATAfegQIFBAM"],h2[data-ved="2ahUKEwiP0pGdlermAhUFYVAKHV8tAmgQ3B0oATAZegQIDhAM"]\').text()',
            'title=($("h1.entry-title, h1.post-title, h1.title, .entry-title, h1").first().text().trim() || container.find("h2").first().text().trim() || "")',
        )
        js = js.replace(
            'image=container.find(\'img[decoding="async"]\').attr("src")||""',
            'image=(container.find(\'img[decoding="async"]\').attr("src") || container.find(\'img[data-lazy-src]\').attr(\'data-lazy-src\') || container.find(\'img\').first().attr(\'src\') || "")',
        )
        js = js.replace(
            'synopsis=container.find(\'strong:contains("DESCRIPTION")\').parent().text().replace("DESCRIPTION:","")',
            'synopsis=(container.find(\'strong:contains("DESCRIPTION"), strong:contains("PLOT"), strong:contains("Synopsis"), strong:contains("Story")\').parent().text().replace(/DESCRIPTION:|PLOT:|Synopsis:|Story:/gi, "").trim() || container.find(".synopsis").text().trim() || "")',
        )
    if pv in ("hdhub", "hdhub4u") and mod_name == "stream":
        target = r'redirectLinkText.match(/href="(https:\/\/hubcloud\.[^\/]+\/drive\/[^"]+)"/)[1]'
        js = js.replace(target, r'(redirectLinkText.match(/href="(https:\/\/hubcloud\.[^\/]+\/drive\/[^"]+)"/)||[])[1]')
    if "netflixmirror" in pv or "netmirror" in pv:
        js = re.sub(r"Date\.now\(\)\s*-\s*startTime\s*<\s*45e3", "Date.now() - startTime < 10e3", js)
        js = re.sub(r"(maxWaitMs\s*=[^;]*?:\s*)45e3\b", r"\g<1>8e3", js)
        js = re.sub(r"(maxWaitingClickPolls\s*=[^;]*?:\s*)5\b", r"\g<1>1", js)
        js = re.sub(r"timeoutMs\s*:\s*12e4\b", "timeoutMs:10e3", js)
    if pv == "kisskh" and mod_name == "posts":
        js = js.replace("{filter:filter,signal:signal,providerContext:providerContext}", "{filter:filter,page:page,signal:signal,providerContext:providerContext}")
        js = js.replace(
            "url=`${baseUrl+filter}&type=0`",
            "url=((b,f,p)=>{let x=(f&&f.trim())||'/api/DramaList/List?type=0&sub=0&country=0&status=0&order=2';if(!x.startsWith('/'))x='/'+x;const n=(typeof p!=='undefined'&&p>1)?p:1;return `${b}${x}${x.includes('?')?'&':'?'}pageSize=100&page=${n}&type=0`;})(baseUrl,filter,typeof page!=='undefined'?page:1)",
        )
        js = js.replace("baseUrl+filter", "baseUrl+(filter||'/api/DramaList/List?type=0&sub=0&country=0&status=0&order=2')")
    if pv == "movieboxweb" and mod_name == "stream":
        js = js.replace(
            'const serialized=cheerio.load(html)("#__NUXT_DATA__").text();return serialized?decodeNuxtData(JSON.parse(serialized)):null',
            'let serialized="";try{serialized=cheerio.load(html)("#__NUXT_DATA__").text()}catch(e){}if(!serialized){const m=(html||"").match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\\s\\S]*?)<\\/script>/i);if(m)serialized=m[1]}try{return serialized?decodeNuxtData(JSON.parse(serialized)):null}catch(e){return null}',
        )
        js = js.replace(
            "const playUrl=absoluteUrl(apiBase,`/wefeed-h5api-bff/subject/play?",
            "const playUrl=absoluteUrl((apiBase&&!apiBase.includes('localhost'))?apiBase:'https://officialmoviebox.com',`/wefeed-h5api-bff/subject/play?",
        )
        js = js.replace(
            "if(err instanceof MovieBoxPlaybackLimitError)throw err;",
            "if(err instanceof MovieBoxPlaybackLimitError){console.warn('[movieBoxWeb] Playback limit hit:',err.message);return null;}",
        )
    if mod_name == "meta" and ("torrentio" in pv or "everything" in pv or "cinemeta" in js.lower()):
        js = js.replace(
            "const meta=null==(_a=response.data)?void 0:_a.meta;",
            "let meta=null==(_a=response.data)?void 0:_a.meta;if(meta){if(!meta.imdb_id&&meta.id)meta.imdb_id=meta.id;if(!meta.id&&meta.imdb_id)meta.id=meta.imdb_id;if(!meta.name&&meta.title)meta.name=meta.title;if(!meta.name)meta.name=imdbId;if(!meta.imdb_id)meta.imdb_id=imdbId;}",
        )
        js = js.replace("meta.imdb_id!==imdbId", "(meta.imdb_id!==imdbId&&meta.id!==imdbId&&false)")
        js = js.replace("cached.imdb_id===imdbId", "(cached.imdb_id===imdbId||cached.id===imdbId)")
        js = js.replace(
            'const url=`${CINEMETA_BASE_URL}/${"series"===type?"series":"movie"}/${imdbId}.json`,',
            'const primaryType=("series"===type?"series":"movie"),altType=("series"===type?"movie":"series"),url=`${CINEMETA_BASE_URL}/${primaryType}/${imdbId}.json`,',
        )
        js = js.replace(
            "request=providerContext.axios.get(url).then(response=>{",
            'request=providerContext.axios.get(url).catch(()=>{const fbAlt=(typeof altType!=="undefined"?altType:("series"===type?"movie":"series"));return providerContext.axios.get(`${CINEMETA_BASE_URL}/${fbAlt}/${imdbId}.json`);}).then(response=>{',
        )
        js = js.replace(
            'if("series"===type){',
            'const effectiveIsSeries=("series"===type||(typeof meta!=="undefined"&&meta&&(meta.type==="series"||(Array.isArray(meta.videos)&&meta.videos.length>0))));if(effectiveIsSeries){',
        )
        cinemeta_fb = 'catch(err){try{const m=link.match(/tt\\d+/),id=(m&&m[0])||link,t=(/\\bseries\\b/i.test(link)||(err&&err.message&&/\\bseries\\b/i.test(err.message)))?"series":"movie";return{title:id,synopsis:"Metadata unavailable from Cinemeta. Streams may still be available.",image:"",imdbId:id,type:t,linkList:[{title:t==="series"?"Episodes":"Movie",directLinks:[{title:id,type:t,link:JSON.stringify({title:id,imdbId:id,type:t})}]}]}}catch(_){throw err}}'
        js = js.replace('catch(err){throwProviderError("Torrentio","metadata",err)}', cinemeta_fb)
        js = js.replace('catch(err){throwProviderError("Everything","metadata",err)}', cinemeta_fb)
    return js

def _fetch_scraper_modules(repo_url: str, provider_value: str, module_names: list[str]) -> dict[str, str]:
    roots = build_repo_urls(repo_url)
    out: dict[str, str] = {}
    for mod in module_names:
        for root in roots:
            try:
                code = _http_get_text(f"{root}/dist/{provider_value}/{mod}.js", timeout=15.0)
                if code.strip():
                    out[mod] = _apply_android_scraper_patches(provider_value, mod, code)
                    break
            except Exception:
                continue
    return out



import glob
import platform
import tarfile
import threading
import zipfile

_node_install_lock = threading.Lock()
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(__file__)))
_LOCAL_NODE_DIR = os.path.join(_PROJECT_ROOT, ".node_runtime")


def _is_executable_file(path: str | None) -> bool:
    if not path or not os.path.isfile(path):
        return False
    if platform.system().lower() == "windows":
        return path.lower().endswith((".exe", ".cmd", ".bat"))
    return os.access(path, os.X_OK)


def find_node_binary() -> str | None:
    """Return an existing Node.js binary path without triggering a network download."""
    sys_name = platform.system().lower()
    candidates: list[str | None] = [
        os.environ.get("VEGA_NODE_BIN"),
        os.environ.get("NODE_BIN"),
        shutil.which("node"),
    ]
    if sys_name == "windows":
        candidates.extend([
            os.path.join(_LOCAL_NODE_DIR, "node.exe"),
            os.path.join(_LOCAL_NODE_DIR, "bin", "node.exe"),
            os.path.join(os.environ.get("ProgramFiles", r"C:\Program Files"), "nodejs", "node.exe"),
            os.path.join(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"), "nodejs", "node.exe"),
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "node", "node.exe"),
            os.path.join(os.environ.get("NVM_SYMLINK", ""), "node.exe") if os.environ.get("NVM_SYMLINK") else None,
        ])
        nvm_home = os.environ.get("NVM_HOME") or os.path.join(os.environ.get("APPDATA", ""), "nvm")
        if nvm_home and os.path.isdir(nvm_home):
            candidates.extend(sorted(glob.glob(os.path.join(nvm_home, "v*", "node.exe")), reverse=True))
    else:
        candidates.extend([
            os.path.join(_LOCAL_NODE_DIR, "bin", "node"),
            "/usr/bin/node",
            "/usr/local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/local/nodejs/bin/node",
        ])

    for candidate in candidates:
        if _is_executable_file(candidate):
            return str(candidate)
    try:
        import nodejs_bin  # type: ignore
        nb = getattr(nodejs_bin, "node_path", None)
        if _is_executable_file(nb):
            return str(nb)
    except Exception:
        pass
    return None


def _find_or_install_node() -> str | None:
    """Find system Node.js 18+ or auto-download portable Node.js 20 into .node_runtime/."""
    existing = find_node_binary()
    if existing:
        return existing

    sys_name = platform.system().lower()
    if sys_name not in ("linux", "windows", "darwin"):
        return None

    ver = "v20.18.1"
    arch_raw = platform.machine().lower()
    arch = "arm64" if arch_raw in ("aarch64", "arm64") else "x64"

    with _node_install_lock:
        existing = find_node_binary()
        if existing:
            return existing

        os.makedirs(_LOCAL_NODE_DIR, exist_ok=True)
        if sys_name == "windows":
            local_bin = os.path.join(_LOCAL_NODE_DIR, "node.exe")
            arc_name = f"node-{ver}-win-{arch}.zip"
            member_path = f"node-{ver}-win-{arch}/node.exe"
        elif sys_name == "darwin":
            local_bin = os.path.join(_LOCAL_NODE_DIR, "bin", "node")
            arc_name = f"node-{ver}-darwin-{arch}.tar.gz"
            member_path = f"node-{ver}-darwin-{arch}/bin/node"
        else:
            local_bin = os.path.join(_LOCAL_NODE_DIR, "bin", "node")
            arc_name = f"node-{ver}-linux-{arch}.tar.xz"
            member_path = f"node-{ver}-linux-{arch}/bin/node"

        url = f"https://nodejs.org/dist/{ver}/{arc_name}"
        arc_path = os.path.join(_LOCAL_NODE_DIR, arc_name)
        try:
            print(f"[IPTVMine] Node.js not found on host; downloading portable {arc_name}...")
            with requests.get(url, headers={"User-Agent": CHROME_UA}, stream=True, timeout=60) as r:
                r.raise_for_status()
                with open(arc_path, "wb") as f:
                    for chunk in r.iter_content(chunk_size=131072):
                        if chunk:
                            f.write(chunk)

            if sys_name == "windows":
                with zipfile.ZipFile(arc_path, "r") as zf:
                    with zf.open(member_path) as src_f, open(local_bin, "wb") as dst_f:
                        shutil.copyfileobj(src_f, dst_f)
            else:
                mode = "r:gz" if sys_name == "darwin" else "r:xz"
                with tarfile.open(arc_path, mode) as tf:
                    member = tf.getmember(member_path)
                    os.makedirs(os.path.join(_LOCAL_NODE_DIR, "bin"), exist_ok=True)
                    with tf.extractfile(member) as src_f, open(local_bin, "wb") as dst_f:
                        shutil.copyfileobj(src_f, dst_f)
                os.chmod(local_bin, 0o755)
            print(f"[IPTVMine] Portable Node.js ready at {local_bin}")
            return local_bin
        except Exception as exc:
            print(f"[IPTVMine] Portable Node.js auto-download failed: {exc}")
            return None
        finally:
            try:
                if os.path.exists(arc_path):
                    os.remove(arc_path)
            except Exception:
                pass


def _safe_node_env() -> dict[str, str]:
    keep = ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "SSL_CERT_FILE", "SSL_CERT_DIR")
    return {k: os.environ[k] for k in keep if os.environ.get(k)}


def _run_node(action: str, repo_url: str, provider_value: str, module_names: list[str], params: dict | None = None):
    node_bin = _find_or_install_node()
    if not node_bin:
        raise RuntimeError("Node.js 18+ could not be found or auto-installed on this server.")

    modules = _fetch_scraper_modules(repo_url, provider_value, module_names)
    if not modules:
        raise RuntimeError(f"Could not download extension modules for '{provider_value}' from provider repository.")

    base_urls = ensure_base_urls(repo_url)
    payload = {
        "action": action,
        "providerValue": provider_value,
        "modules": modules,
        "baseUrls": base_urls,
        "params": params or {},
    }
    proc = subprocess.run(
        [node_bin, _EXEC_SCRIPT],
        input=json.dumps(payload, ensure_ascii=False),
        text=True,
        encoding="utf-8",
        errors="replace",
        capture_output=True,
        timeout=35,
        env=_safe_node_env(),
    )
    stdout = (proc.stdout or "").strip()
    if not stdout:
        raise RuntimeError(f"Vega runner produced no output (stderr: {(proc.stderr or '').strip()[:200]})")
    data = json.loads(stdout.splitlines()[-1])
    if not data.get("ok"):
        raise RuntimeError(data.get("error") or "Unknown scraper error")
    return data.get("result")


def get_catalog(repo_url: str, provider_value: str, force_refresh: bool = False, owner_key: str = "global") -> dict:
    ck = f"{owner_key}::cat::{repo_url}::{provider_value}"
    if not force_refresh:
        hit = _cache_get(ck, 900.0)
        if hit is not None:
            return hit
    res = _run_node("catalog", repo_url, provider_value, ["catalog"])
    out = res if isinstance(res, dict) else {"catalog": [], "genres": []}
    if out.get("catalog") or out.get("genres"):
        _cache_set(ck, out)
    return out


def get_posts(repo_url: str, provider_value: str, filter_str: str = "", page: int = 1, force_refresh: bool = False, owner_key: str = "global") -> list[dict]:
    actual_filter = filter_str or ""
    if not actual_filter:
        try:
            cat_res = get_catalog(repo_url, provider_value, owner_key=owner_key)
            cats = cat_res.get("catalog") or []
            if cats and isinstance(cats[0], dict) and cats[0].get("filter"):
                actual_filter = str(cats[0]["filter"])
        except Exception:
            pass
    if not actual_filter:
        pv_low = (provider_value or "").lower()
        if pv_low == "autoembed":
            actual_filter = "/top/catalog/movie/top.json"
        elif pv_low == "kisskh":
            actual_filter = "/api/DramaList/List?type=0&sub=0&country=0&status=0&order=2"
    ck = f"{owner_key}::posts::{repo_url}::{provider_value}::{actual_filter}::{page}"
    if not force_refresh:
        hit = _cache_get(ck, 600.0)
        if hit is not None:
            return hit
    res = _run_node("posts", repo_url, provider_value, ["posts", "catalog"], {"filter": actual_filter, "page": page})
    out = res if isinstance(res, list) else []
    if out:
        _cache_set(ck, out)
    return out


def search_posts(repo_url: str, provider_value: str, query: str, page: int = 1, force_refresh: bool = False, owner_key: str = "global") -> list[dict]:
    ck = f"{owner_key}::search::{repo_url}::{provider_value}::{query.strip().lower()}::{page}"
    if not force_refresh:
        hit = _cache_get(ck, 300.0)
        if hit is not None:
            return hit
    res = _run_node("search", repo_url, provider_value, ["posts"], {"query": query, "page": page})
    out = res if isinstance(res, list) else []
    if out:
        _cache_set(ck, out)
    return out


def get_meta(repo_url: str, provider_value: str, link: str, force_refresh: bool = False, owner_key: str = "global") -> dict:
    ck = f"{owner_key}::meta::{repo_url}::{provider_value}::{link}"
    if not force_refresh:
        hit = _cache_get(ck, 900.0)
        if hit is not None:
            return hit
    res = _run_node("meta", repo_url, provider_value, ["meta"], {"link": link})
    out = res if isinstance(res, dict) else {}
    if out.get("title") or out.get("linkList"):
        _cache_set(ck, out)
    return out


def get_episodes(repo_url: str, provider_value: str, url: str, force_refresh: bool = False, owner_key: str = "global") -> list[dict]:
    ck = f"{owner_key}::eps::{repo_url}::{provider_value}::{url}"
    if not force_refresh:
        hit = _cache_get(ck, 900.0)
        if hit is not None:
            return hit
    res = _run_node("episodes", repo_url, provider_value, ["episodes"], {"url": url})
    out = res if isinstance(res, list) else []
    if out:
        _cache_set(ck, out)
    return out


def _is_direct_media_url(url: str) -> bool:
    u = str(url or "").strip()
    if not u.lower().startswith(("http://", "https://")):
        return False
    return bool(re.search(r"\.(mp4|mkv|webm|m3u8)(\?|#|$)", u, re.I))


def _extract_episode_number(text: str) -> int | None:
    s = str(text or "").strip()
    if not s:
        return None
    m = re.search(r"\b(?:s\d{1,2}\s*[-._ ]*)?(?:episode|ep\.?|e)\s*[-._ ]*0*(\d{1,4})\b(?!\s*[-–—]\s*\d)", s, re.I)
    if m:
        return int(m.group(1))
    m2 = re.match(r"^\s*0*(\d{1,4})\s*(?:[-–—:].*)?$", s)
    if m2:
        return int(m2.group(1))
    return None


def _norm_ep_title(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(text or "").lower()).strip()


def _find_matching_episode(items: list[dict], target_ep_num: int | None, target_title: str) -> dict | None:
    if not items:
        return None
    if target_ep_num is not None:
        for it in items:
            if not isinstance(it, dict):
                continue
            link = (it.get("link") or (it.get("directLinks") or [{}])[0].get("link") or "").strip()
            if not link:
                continue
            if _extract_episode_number(it.get("title", "")) == target_ep_num:
                return it
    norm_target = _norm_ep_title(target_title)
    if len(norm_target) >= 4:
        for it in items:
            if not isinstance(it, dict):
                continue
            link = (it.get("link") or (it.get("directLinks") or [{}])[0].get("link") or "").strip()
            if not link:
                continue
            norm_it = _norm_ep_title(it.get("title", ""))
            if norm_it and (norm_it == norm_target or norm_it in norm_target or norm_target in norm_it):
                return it
    return None


def _clean_search_query(title: str) -> str:
    s = str(title or "").strip()
    if not s:
        return ""
    s = re.sub(r"[\[(].*?[\])]", " ", s)
    s = re.sub(r"\b(480p|720p|1080p|2160p|4k|web-dl|webrip|bluray|hdrip|dual\s+audio|hindi|english|x264|x265|hevc|10bit|esub|season\s*\d+|episode\s*\d+)\b.*", "", s, flags=re.I)
    s = re.sub(r"[^a-zA-Z0-9\s:'&-]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if not s:
        words = re.findall(r"[a-zA-Z0-9]+", str(title or ""))
        s = " ".join(words[:3])
    return s


def _pick_best_search_post(posts: list[dict], query: str) -> dict | None:
    q_words = [w for w in _norm_ep_title(query).split() if w]
    if not q_words:
        return posts[0] if posts else None
    best = None
    best_score = -1
    for post in (posts or [])[:6]:
        if not isinstance(post, dict) or not post.get("link"):
            continue
        p_norm = _norm_ep_title(post.get("title", ""))
        p_words = p_norm.split()
        if not p_words or not all(w in p_words for w in q_words):
            continue
        score = 100 - len(p_words) + (50 if p_norm.startswith(" ".join(q_words)) else 0)
        if score > best_score:
            best_score = score
            best = post
    return best


def get_streams(repo_url: str, provider_value: str, link: str, media_type: str = "movie", probe: bool = True) -> list[dict]:
    res = _run_node("stream", repo_url, provider_value, ["stream"], {"link": link, "type": media_type})
    streams = []
    for s in (res if isinstance(res, list) else []):
        if not isinstance(s, dict) or not s.get("link"):
            continue
        clean_link, piped_hdrs = _split_url_and_headers(s["link"])
        if not clean_link:
            continue
        item = dict(s)
        item["link"] = clean_link
        if piped_hdrs:
            item["headers"] = {**piped_hdrs, **(item.get("headers") or {})}
        streams.append(item)
    if probe and streams:
        streams = filter_and_rank_playable(streams)
    return streams


def resolve_with_auto_fallback(
    repo_url: str,
    scraper_value: str,
    initial_link: str,
    media_type: str = "movie",
    meta: dict | None = None,
    item_title: str = "",
    movie_title: str = "",
    season_title: str = "",
    owner_key: str | None = None,
) -> dict:
    """
    Mirrors VegaStreamFallbackEngine:
    1. Try requested link (probing live fast links, keeping raw extracted links as last resort).
    2. Try alternate servers in meta matching the exact episode (or movie links).
    3. Cross-extension fallback across installed scrapers if current scraper yields no live streams.
    4. Return last-resort unprobed streams or direct media URL before giving up.
    """
    tried = []
    last_resort = None
    deadline = time.monotonic() + 45.0
    is_series = str(media_type or "").lower() == "series"
    target_ep_num = _extract_episode_number(item_title) if is_series else None

    def try_resolve(scraper: str, target_link: str, t_type: str, srv_title: str, is_fb: bool) -> dict | None:
        nonlocal last_resort
        if time.monotonic() >= deadline and last_resort is not None:
            return None
        try:
            raw = get_streams(repo_url, scraper, target_link, t_type, probe=False)
            if not raw:
                return None
            playable = filter_and_rank_playable(raw)
            if playable:
                return {"streams": playable, "server_title": srv_title, "provider_value": scraper, "is_fallback": is_fb}
            if last_resort is None:
                last_resort = {"streams": raw, "server_title": srv_title, "provider_value": scraper, "is_fallback": is_fb}
        except Exception as exc:
            tried.append(f"{srv_title}: {exc}")
        return None

    hit = try_resolve(scraper_value, initial_link, media_type, item_title or "Direct Link", False)
    if hit:
        return hit

    def server_sort_key(srv):
        t = str(srv.get("title", "")).lower()
        if any(k in t for k in ("10bit", "10-bit", "hevc", "x265", "h265")):
            return 2
        if "720p" in t or "1080p" in t:
            return 0
        return 1

    def search_meta_servers(scraper: str, src_meta: dict | None, skip_link: str, is_fb: bool, max_servers: int | None = None) -> dict | None:
        link_list = sorted((src_meta or {}).get("linkList") or [], key=server_sort_key)
        if max_servers:
            link_list = link_list[:max_servers]
        for server in link_list:
            if time.monotonic() >= deadline:
                break
            srv_label = server.get("title") or "Fallback Server"
            if is_series:
                dls = server.get("directLinks") or []
                dl = _find_matching_episode(dls, target_ep_num, item_title) if (target_ep_num is not None or item_title) else None
                if dl:
                    dl_link = (dl.get("link") or "").strip()
                    if dl_link and dl_link != skip_link:
                        res = try_resolve(scraper, dl_link, dl.get("type") or media_type, srv_label, is_fb)
                        if res:
                            return res
                ep_url = (server.get("episodesLink") or "").strip()
                if ep_url and (target_ep_num is not None or item_title):
                    try:
                        eps = get_episodes(repo_url, scraper, ep_url, owner_key=owner_key)
                        ep = _find_matching_episode(eps, target_ep_num, item_title)
                        if ep:
                            ep_link = (ep.get("link") or (ep.get("directLinks") or [{}])[0].get("link") or ep.get("episodesLink") or "").strip()
                            if ep_link and ep_link != skip_link:
                                ep_type = "series" if (not ep.get("link") and not ep.get("directLinks") and ep.get("episodesLink")) else media_type
                                res = try_resolve(scraper, ep_link, ep_type, f"{srv_label} • {ep.get('title') or item_title}".strip(" •"), is_fb)
                                if res:
                                    return res
                    except Exception as exc:
                        tried.append(f"{srv_label} episodes: {exc}")
            else:
                for dl in server.get("directLinks") or []:
                    dl_link = (dl.get("link") or "").strip()
                    if not dl_link or dl_link == skip_link:
                        continue
                    res = try_resolve(scraper, dl_link, dl.get("type") or media_type, srv_label or dl.get("title") or "Fallback Server", is_fb)
                    if res:
                        return res
        return None

    hit = search_meta_servers(scraper_value, meta, initial_link, is_fb=True)
    if hit:
        return hit

    search_title = _clean_search_query(movie_title or (meta or {}).get("title") or "")
    if search_title and (not is_series or target_ep_num is not None or item_title):
        installed = [s for s in database.get_installed_extensions(owner_key=owner_key) if s and s.lower() != scraper_value.lower()]
        priority = ["vega", "drive", "moviesmod", "uhdmovies", "hdhub", "hdhub4u", "topmovies", "1cinevood", "katmovie", "multi", "movieboxweb"]
        installed.sort(key=lambda s: priority.index(s.lower()) if s.lower() in priority else len(priority))
        for alt_scraper in installed[:4]:
            if time.monotonic() >= deadline:
                break
            try:
                posts = search_posts(repo_url, alt_scraper, search_title, 1, owner_key=owner_key)
                post = _pick_best_search_post(posts, search_title)
                if not post:
                    continue
                alt_meta = get_meta(repo_url, alt_scraper, post["link"], owner_key=owner_key)
                hit = search_meta_servers(alt_scraper, alt_meta, initial_link, is_fb=True, max_servers=3)
                if hit:
                    hit["server_title"] = f"{alt_scraper} • {hit['server_title']}"
                    return hit
            except Exception as exc:
                tried.append(f"{alt_scraper}: {exc}")

    if last_resort and last_resort.get("streams"):
        return last_resort

    if _is_direct_media_url(initial_link) and "pixeldrain" not in initial_link.lower() and "pdrain" not in initial_link.lower():
        direct_streams = [{"server": "Direct", "link": initial_link, "headers": {}, "type": "m3u8" if ".m3u8" in initial_link.lower() else "mp4"}]
        return {
            "streams": direct_streams,
            "server_title": "Direct Link",
            "provider_value": scraper_value,
            "is_fallback": False,
        }

    err_msg = "No playable streams found for this episode." if is_series else "No playable live streams found across servers."
    return {"streams": [], "error": err_msg, "tried": tried}
