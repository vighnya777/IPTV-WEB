import * as database from "./database.js";
import { extractDirectFromHostUrl, isDirectMediaUrl, isExtractableHostUrl } from "./hostExtractors.js";
import {
  CHROME_UA,
  enrichStreamSizes,
  filterAndRankPlayable,
  type StreamItem,
} from "./streamSelector.js";
import { executeVegaAction } from "./vegaRuntime.js";

const fileCache = new Map<string, { text: string; at: number }>();
const baseUrlsCache: Record<string, string> = {};
let baseUrlsFetchedAt = 0;
const manifestCache = new Map<string, { data: any[]; at: number }>();
const apiResultCache = new Map<string, { data: any; at: number }>();

const FILE_TTL_MS = 6 * 3600 * 1000;
const BASE_URL_TTL_MS = 900 * 1000;
const MANIFEST_TTL_MS = 600 * 1000;
const API_CACHE_TTL_MS = 600 * 1000;
const MAX_API_CACHE_ENTRIES = 500;

function cacheGet(key: string, ttlMs = API_CACHE_TTL_MS): any | null {
  const entry = apiResultCache.get(key);
  if (entry && Date.now() - entry.at < ttlMs) return entry.data;
  return null;
}

function cacheSet(key: string, value: any): any {
  if (value) {
    if (apiResultCache.size >= MAX_API_CACHE_ENTRIES) {
      const oldest = apiResultCache.keys().next().value;
      if (oldest) apiResultCache.delete(oldest);
    }
    apiResultCache.set(key, { data: value, at: Date.now() });
  }
  return value;
}

export function clearApiCache(): void {
  apiResultCache.clear();
}

export function resolveVegaRepoUrl(raw: string, defaultAuthor = "vega-org"): string {
  let trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";

  let low = trimmed.toLowerCase();
  if (!low.startsWith("http://") && !low.startsWith("https://")) {
    if (
      [
        "github.com/",
        "raw.githubusercontent.com/",
        "codeberg.org/",
        "gitlab.com/",
        "bitbucket.org/",
      ].some((p) => low.startsWith(p))
    ) {
      trimmed = "https://" + trimmed;
      low = trimmed.toLowerCase();
    }
  }

  const normalizeAuthor = (author: string) =>
    author.toLowerCase() === "vega" ? defaultAuthor : author;

  if (low.startsWith("http://") || low.startsWith("https://")) {
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length && segments[segments.length - 1].toLowerCase() === "manifest.json") {
        segments.pop();
      }
      if (host === "github.com" && segments.length >= 2) {
        const owner = normalizeAuthor(segments[0]);
        const repo = segments[1].replace(/\.git$/i, "");
        const branch =
          segments.length >= 4 && (segments[2] === "tree" || segments[2] === "blob")
            ? segments[3]
            : "main";
        return `https://raw.githubusercontent.com/${owner}/${repo}/refs/heads/${branch}`;
      }
      if (host === "raw.githubusercontent.com" && segments.length >= 3) {
        const owner = normalizeAuthor(segments[0]);
        const repo = segments[1];
        const rest = segments.slice(2);
        if (rest.length >= 3 && rest[0] === "refs" && rest[1] === "heads") {
          return `https://raw.githubusercontent.com/${owner}/${repo}/refs/heads/${rest.slice(2).join("/")}`;
        }
        return `https://raw.githubusercontent.com/${owner}/${repo}/${rest.join("/")}`;
      }
      if (host === "codeberg.org" && segments.length >= 2) {
        const owner = segments[0];
        const repo = segments[1].replace(/\.git$/i, "");
        const branch =
          segments.length >= 5 &&
          (segments[2] === "raw" || segments[2] === "src") &&
          segments[3] === "branch"
            ? segments[4]
            : "main";
        return `https://codeberg.org/${owner}/${repo}/raw/branch/${branch}`;
      }
      if (host === "gitlab.com" && segments.length >= 2) {
        const owner = segments[0];
        const repo = segments[1].replace(/\.git$/i, "");
        const branch =
          segments.length >= 5 &&
          segments[2] === "-" &&
          ["raw", "tree", "blob"].includes(segments[3])
            ? segments[4]
            : "main";
        return `https://gitlab.com/${owner}/${repo}/-/raw/${branch}`;
      }
      if (host === "bitbucket.org" && segments.length >= 2) {
        const owner = segments[0];
        const repo = segments[1].replace(/\.git$/i, "");
        const branch =
          segments.length >= 4 && (segments[2] === "raw" || segments[2] === "src")
            ? segments[3]
            : "main";
        return `https://bitbucket.org/${owner}/${repo}/raw/${branch}`;
      }
    } catch {
      // fall through
    }
    let clean = trimmed.split("?")[0].split("#")[0];
    if (clean.toLowerCase().endsWith("/manifest.json")) {
      clean = clean.slice(0, -"/manifest.json".length);
    }
    return clean.replace(/\/+$/, "");
  }

  const shorthand = trimmed.replace(/^@+/, "").trim();
  if (shorthand.includes("/")) {
    const parts = shorthand.split("/").filter(Boolean);
    if (parts.length >= 2) {
      const owner = normalizeAuthor(parts[0]);
      const repo = parts[1].replace(/\.git$/i, "");
      return `https://raw.githubusercontent.com/${owner}/${repo}/refs/heads/main`;
    }
  }
  const cleanAuthor = normalizeAuthor(shorthand);
  return `https://raw.githubusercontent.com/${cleanAuthor}/vega-providers/refs/heads/main`;
}

export function toJsdelivrMirror(rawGithubUrl: string): string | null {
  const m = String(rawGithubUrl || "")
    .trim()
    .replace(/\/+$/, "")
    .match(
      /^https?:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?([^/]+)\/?$/i
    );
  if (!m) return null;
  return `https://cdn.jsdelivr.net/gh/${m[1]}/${m[2]}@${m[3]}`;
}

export function buildRepoUrls(repoUrl: string): string[] {
  const resolved = resolveVegaRepoUrl(repoUrl);
  if (!resolved) return [];
  const cleanRoot = resolved.toLowerCase().split("?")[0].endsWith(".json")
    ? resolved.slice(0, resolved.lastIndexOf("/"))
    : resolved;
  const out: string[] = [];
  for (const cand of [cleanRoot, toJsdelivrMirror(cleanRoot)]) {
    if (cand && !out.includes(cand)) out.push(cand);
  }
  return out;
}

async function httpGetText(url: string, timeoutMs = 15000): Promise<string> {
  const cached = fileCache.get(url);
  if (cached && Date.now() - cached.at < FILE_TTL_MS) return cached.text;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": CHROME_UA, Accept: "*/*" },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    if (text.trim()) fileCache.set(url, { text, at: Date.now() });
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureBaseUrls(repoUrl = ""): Promise<Record<string, string>> {
  const now = Date.now();
  if (Object.keys(baseUrlsCache).length && now - baseUrlsFetchedAt < BASE_URL_TTL_MS) {
    return { ...baseUrlsCache };
  }

  const vegaUrls: string[] = [];
  if (repoUrl) vegaUrls.push(repoUrl);
  for (const p of database.listProviders("VEGA", true)) {
    if (!vegaUrls.includes(p.url)) vegaUrls.push(p.url);
  }

  const sources: string[] = [];
  for (const raw of vegaUrls) {
    const low = raw.toLowerCase().split("?")[0];
    if (low.endsWith(".json")) {
      sources.push(raw);
    } else {
      for (const root of buildRepoUrls(raw)) {
        for (const fname of ["urls.json", "modflix.json", "movies.json"]) {
          sources.push(`${root}/${fname}`);
        }
      }
    }
  }

  for (const src of sources) {
    try {
      const text = await httpGetText(src, 10000);
      const data = JSON.parse(text);
      if (data && typeof data === "object" && !Array.isArray(data)) {
        let found = 0;
        for (const [k, v] of Object.entries<any>(data)) {
          if (v && typeof v === "object" && v.url) {
            baseUrlsCache[k] = String(v.url).trim();
            if (v.name && !baseUrlsCache[String(v.name).trim()]) {
              baseUrlsCache[String(v.name).trim()] = String(v.url).trim();
            }
            found++;
          } else if (typeof v === "string" && /^https?:\/\//i.test(v)) {
            baseUrlsCache[k] = v.trim();
            found++;
          }
        }
        if (found) {
          baseUrlsFetchedAt = now;
          break;
        }
      }
    } catch {
      continue;
    }
  }
  return { ...baseUrlsCache };
}

function splitUrlAndHeaders(rawUrl: string): [string, Record<string, string>] {
  const s = String(rawUrl || "").trim();
  if (!s.includes("|")) return [s, {}];
  const [base, hdrStr] = s.split("|", 2);
  const hdrs: Record<string, string> = {};
  for (const part of (hdrStr || "").split("&")) {
    const eq = part.indexOf("=");
    if (eq > 0) {
      const k = part.slice(0, eq).trim();
      const v = part.slice(eq + 1).trim();
      if (k && v) hdrs[k] = v;
    }
  }
  return [base.trim(), hdrs];
}

function normalizeManifestEntries(data: any[]): any[] {
  return data
    .filter((item) => item && typeof item === "object" && item.value)
    .map((item) => ({
      value: String(item.value || ""),
      display_name: String(item.display_name || item.name || item.value),
      version: String(item.version || "1.0"),
      icon: String(item.icon || ""),
      type: String(item.type || "global"),
      disabled: Boolean(item.disabled),
    }));
}

async function manifestFromScraperMap(repoUrl: string, data: Record<string, any>): Promise<any[]> {
  const entries: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === "object" && v.url) {
      const u = String(v.url).trim();
      baseUrlsCache[k] = u;
      if (v.name && !baseUrlsCache[String(v.name).trim()]) {
        baseUrlsCache[String(v.name).trim()] = u;
      }
      entries[k] = String(v.name || k).trim();
    } else if (typeof v === "string" && /^https?:\/\//i.test(v)) {
      baseUrlsCache[k] = v.trim();
      entries[k] = k;
    }
  }
  if (!Object.keys(entries).length) return [];
  baseUrlsFetchedAt = Date.now();

  let baseManifest: any[] = [];
  for (const root of buildRepoUrls(repoUrl)) {
    try {
      const mData = JSON.parse(await httpGetText(`${root}/manifest.json`, 10000));
      if (Array.isArray(mData)) {
        baseManifest = normalizeManifestEntries(mData);
        break;
      }
    } catch {
      continue;
    }
  }

  const byKey = new Map(baseManifest.map((m) => [m.value.toLowerCase(), m]));
  return Object.entries(entries).map(([key, name]) => {
    const hit = byKey.get(key.toLowerCase());
    return hit
      ? { ...hit, display_name: name || hit.display_name }
      : {
          value: key,
          display_name: name || key,
          version: "1.0",
          icon: "",
          type: "global",
          disabled: false,
        };
  });
}

export async function fetchManifest(repoUrl: string, forceRefresh = false): Promise<any[]> {
  const cached = manifestCache.get(repoUrl);
  if (!forceRefresh && cached && Date.now() - cached.at < MANIFEST_TTL_MS) {
    return cached.data;
  }

  const low = repoUrl.toLowerCase().split("?")[0];
  const urlsToTry: string[] = [];
  if (low.endsWith(".json")) {
    urlsToTry.push(repoUrl);
    const mirror = toJsdelivrMirror(repoUrl);
    if (mirror) urlsToTry.push(mirror);
  }
  for (const root of buildRepoUrls(repoUrl)) {
    const u = `${root}/manifest.json`;
    if (!urlsToTry.includes(u)) urlsToTry.push(u);
  }

  let lastErr: any = null;
  for (const u of urlsToTry) {
    try {
      const text = await httpGetText(u, 15000);
      const data = JSON.parse(text);
      if (Array.isArray(data) && data.length) {
        const normalized = normalizeManifestEntries(data);
        manifestCache.set(repoUrl, { data: normalized, at: Date.now() });
        return normalized;
      }
      if (data && typeof data === "object" && Object.keys(data).length) {
        const mapped = await manifestFromScraperMap(repoUrl, data);
        if (mapped.length) {
          manifestCache.set(repoUrl, { data: mapped, at: Date.now() });
          return mapped;
        }
      }
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastErr) {
    throw new Error(`Failed to fetch manifest.json from ${urlsToTry[0]}: ${lastErr?.message || lastErr}`);
  }
  return [];
}

function applyAndroidScraperPatches(providerValue: string, modName: string, code: string): string {
  let js = code;
  const pv = (providerValue || "").toLowerCase();

  if (pv === "vega" && modName === "meta") {
    js = js.replace(
      'let title=$("h1.post-title").text().trim();',
      'let title=$("h1.entry-title, h1.post-title, h1.title, .entry-title, h1").first().text().trim();'
    );
    js = js.replace(
      "return list.each((index,element)=>{",
      "if(list){list.each((index,element)=>{"
    );
    js = js.replace(
      "}),{title:title,synopsis:synopsis,image:image,imdbId:imdbId,type:type,linkList:links}",
      "});}return {title:title,synopsis:synopsis,image:image,imdbId:imdbId,type:type,linkList:links}"
    );
  }

  if (modName === "stream") {
    js = js.replace(
      "if(!openWebView)throw console.log(`hubcloudExtractor: 403 Forbidden for ${link}, but openWebView solver is not available!`),error",
      "if(!openWebView){return streamLinks}"
    );
    js = js.replace(
      "if(403!==(null==(_b=error.response)?void 0:_b.status)||!openWebView)throw error",
      "if(403!==(null==(_b=error.response)?void 0:_b.status)){throw error}"
    );
    const stalePrefix =
      'headers.Cookie||(headers.Cookie="ext_name=ojplmecpdpgccookcobabopnaifgidhf';
    while (js.includes(stalePrefix)) {
      const start = js.indexOf(stalePrefix);
      const end = js.indexOf('")', start + stalePrefix.length);
      if (end === -1) break;
      js = js.slice(0, start) + 'headers.Cookie=(headers.Cookie||"")' + js.slice(end + 2);
    }
    js = js.replace(
      'const baseUrl=link.split("/").slice(0,3).join("/"),streamLinks=[],openWebView=null==providerContext?void 0:providerContext.openWebView',
      'const baseUrl=link.split("/").slice(0,3).join("/"),streamLinks=[],openWebView=(null==providerContext?void 0:providerContext.openWebView)||null'
    );
    js = js.replace(
      'throwProviderError("HubCloud",`extract ${link}`,error)',
      "console.warn('HubCloud extract failed:',error&&error.message||error);return[]"
    );
    js = js.replace(
      'newLink.includes("?link=")&&(newLink=newLink.split("?link=")[1]||newLink)',
      'newLink.includes("?link=")&&(newLink=decodeURIComponent(newLink.split("?link=")[1]||newLink))'
    );
    js = js.replace(
      'const runner=new Function("navigator","window","document","location",`${code}\\nreturn generateWT;`)',
      'let runner;try{runner=new Function("navigator","window","document","location",`${code}\\nreturn generateWT;`)}catch(e){return accountToken=>accountToken}'
    );
    js = js.replace(
      'throwProviderError("Vega","stream",error)',
      "console.warn('Vega stream error:',error&&error.message||error);return[]"
    );
    js = js.replace(/Date\.now\(\)\s*-\s*startTime\s*<\s*45e3/g, "Date.now() - startTime < 15e3");
  }

  if ((pv === "hdhub" || pv === "hdhub4u") && modName === "meta") {
    js = js.replace(
      'container=$(".page-body")',
      'container=$(".entry-content, .post-inner, .post-content, .page-body, .page-content, article, #content")'
    );
    js = js.replace(
      'title=container.find(\'h2[data-ved="2ahUKEwjL0NrBk4vnAhWlH7cAHRCeAlwQ3B0oATAfegQIFBAM"],h2[data-ved="2ahUKEwiP0pGdlermAhUFYVAKHV8tAmgQ3B0oATAZegQIDhAM"]\').text()',
      'title=($("h1.entry-title, h1.post-title, h1.title, .entry-title, h1").first().text().trim() || container.find("h2").first().text().trim() || "")'
    );
    js = js.replace(
      'image=container.find(\'img[decoding="async"]\').attr("src")||""',
      'image=(container.find(\'img[decoding="async"]\').attr("src") || container.find(\'img[data-lazy-src]\').attr(\'data-lazy-src\') || container.find(\'img\').first().attr(\'src\') || "")'
    );
    js = js.replace(
      'synopsis=container.find(\'strong:contains("DESCRIPTION")\').parent().text().replace("DESCRIPTION:","")',
      'synopsis=(container.find(\'strong:contains("DESCRIPTION"), strong:contains("PLOT"), strong:contains("Synopsis"), strong:contains("Story")\').parent().text().replace(/DESCRIPTION:|PLOT:|Synopsis:|Story:/gi, "").trim() || container.find(".synopsis").text().trim() || "")'
    );
  }

  if ((pv === "hdhub" || pv === "hdhub4u") && modName === "stream") {
    js = js.replace(
      'redirectLinkText.match(/href="(https:\\/\\/hubcloud\\.[^\\/]+\\/drive\\/[^"]+)"/)[1]',
      '(redirectLinkText.match(/href="(https:\\/\\/hubcloud\\.[^\\/]+\\/drive\\/[^"]+)"/)||[])[1]'
    );
  }

  if (pv.includes("netflixmirror") || pv.includes("netmirror")) {
    js = js.replace(/Date\.now\(\)\s*-\s*startTime\s*<\s*45e3/g, "Date.now() - startTime < 10e3");
    js = js.replace(/(maxWaitMs\s*=[^;]*?:\s*)45e3\b/g, "$18e3");
    js = js.replace(/(maxWaitingClickPolls\s*=[^;]*?:\s*)5\b/g, "$11");
    js = js.replace(/timeoutMs\s*:\s*12e4\b/g, "timeoutMs:10e3");
  }

  if (pv === "kisskh" && modName === "posts") {
    js = js.replace(
      "{filter:filter,signal:signal,providerContext:providerContext}",
      "{filter:filter,page:page,signal:signal,providerContext:providerContext}"
    );
    js = js.replace(
      "url=`${baseUrl+filter}&type=0`",
      "url=((b,f,p)=>{let x=(f&&f.trim())||'/api/DramaList/List?type=0&sub=0&country=0&status=0&order=2';if(!x.startsWith('/'))x='/'+x;const n=(typeof p!=='undefined'&&p>1)?p:1;return `${b}${x}${x.includes('?')?'&':'?'}pageSize=100&page=${n}&type=0`;})(baseUrl,filter,typeof page!=='undefined'?page:1)"
    );
    js = js.replace(
      "baseUrl+filter",
      "baseUrl+(filter||'/api/DramaList/List?type=0&sub=0&country=0&status=0&order=2')"
    );
  }

  if (pv === "movieboxweb" && modName === "stream") {
    js = js.replace(
      'const serialized=cheerio.load(html)("#__NUXT_DATA__").text();return serialized?decodeNuxtData(JSON.parse(serialized)):null',
      'let serialized="";try{serialized=cheerio.load(html)("#__NUXT_DATA__").text()}catch(e){}if(!serialized){const m=(html||"").match(/<script[^>]*id="__NUXT_DATA__"[^>]*>([\\s\\S]*?)<\\/script>/i);if(m)serialized=m[1]}try{return serialized?decodeNuxtData(JSON.parse(serialized)):null}catch(e){return null}'
    );
    js = js.replace(
      "const playUrl=absoluteUrl(apiBase,`/wefeed-h5api-bff/subject/play?",
      "const playUrl=absoluteUrl((apiBase&&!apiBase.includes('localhost'))?apiBase:'https://officialmoviebox.com',`/wefeed-h5api-bff/subject/play?"
    );
    js = js.replace(
      "if(err instanceof MovieBoxPlaybackLimitError)throw err;",
      "if(err instanceof MovieBoxPlaybackLimitError){console.warn('[movieBoxWeb] Playback limit hit:',err.message);return null;}"
    );
  }

  if (
    modName === "meta" &&
    (pv.includes("torrentio") ||
      pv.includes("everything") ||
      js.toLowerCase().includes("cinemeta"))
  ) {
    js = js.replace(
      "const meta=null==(_a=response.data)?void 0:_a.meta;",
      "let meta=null==(_a=response.data)?void 0:_a.meta;if(meta){if(!meta.imdb_id&&meta.id)meta.imdb_id=meta.id;if(!meta.id&&meta.imdb_id)meta.id=meta.imdb_id;if(!meta.name&&meta.title)meta.name=meta.title;if(!meta.name)meta.name=imdbId;if(!meta.imdb_id)meta.imdb_id=imdbId;}"
    );
    js = js.replace("meta.imdb_id!==imdbId", "(meta.imdb_id!==imdbId&&meta.id!==imdbId&&false)");
    js = js.replace("cached.imdb_id===imdbId", "(cached.imdb_id===imdbId||cached.id===imdbId)");
    js = js.replace(
      'const url=`${CINEMETA_BASE_URL}/${"series"===type?"series":"movie"}/${imdbId}.json`,',
      'const primaryType=("series"===type?"series":"movie"),altType=("series"===type?"movie":"series"),url=`${CINEMETA_BASE_URL}/${primaryType}/${imdbId}.json`,'
    );
    js = js.replace(
      "request=providerContext.axios.get(url).then(response=>{",
      'request=providerContext.axios.get(url).catch(()=>{const fbAlt=(typeof altType!=="undefined"?altType:("series"===type?"movie":"series"));return providerContext.axios.get(`${CINEMETA_BASE_URL}/${fbAlt}/${imdbId}.json`);}).then(response=>{'
    );
    js = js.replace(
      'if("series"===type){',
      'const effectiveIsSeries=("series"===type||(typeof meta!=="undefined"&&meta&&(meta.type==="series"||(Array.isArray(meta.videos)&&meta.videos.length>0))));if(effectiveIsSeries){'
    );
    const cinemetaFb =
      'catch(err){try{const m=link.match(/tt\\d+/),id=(m&&m[0])||link,t=(/\\bseries\\b/i.test(link)||(err&&err.message&&/\\bseries\\b/i.test(err.message)))?"series":"movie";return{title:id,synopsis:"Metadata unavailable from Cinemeta. Streams may still be available.",image:"",imdbId:id,type:t,linkList:[{title:t==="series"?"Episodes":"Movie",directLinks:[{title:id,type:t,link:JSON.stringify({title:id,imdbId:id,type:t})}]}]}}catch(_){throw err}}';
    js = js.replace('catch(err){throwProviderError("Torrentio","metadata",err)}', cinemetaFb);
    js = js.replace('catch(err){throwProviderError("Everything","metadata",err)}', cinemetaFb);
  }

  return js;
}

async function fetchScraperModules(
  repoUrl: string,
  providerValue: string,
  moduleNames: string[]
): Promise<Record<string, string>> {
  const roots = buildRepoUrls(repoUrl);
  const out: Record<string, string> = {};
  await Promise.all(
    moduleNames.map(async (mod) => {
      for (const root of roots) {
        try {
          const code = await httpGetText(
            `${root}/dist/${providerValue}/${mod}.js`,
            15000
          );
          if (code.trim()) {
            out[mod] = applyAndroidScraperPatches(providerValue, mod, code);
            break;
          }
        } catch {
          continue;
        }
      }
    })
  );
  return out;
}

async function runVega(
  action: "catalog" | "posts" | "search" | "meta" | "episodes" | "stream",
  repoUrl: string,
  providerValue: string,
  moduleNames: string[],
  params: Record<string, any> = {}
): Promise<any> {
  const [modules, baseUrls] = await Promise.all([
    fetchScraperModules(repoUrl, providerValue, moduleNames),
    ensureBaseUrls(repoUrl),
  ]);
  if (!Object.keys(modules).length) {
    throw new Error(
      `Could not download extension modules for '${providerValue}' from provider repository.`
    );
  }
  return executeVegaAction({
    action,
    providerValue,
    modules,
    baseUrls,
    params,
  });
}

export async function getCatalog(
  repoUrl: string,
  providerValue: string,
  forceRefresh = false,
  ownerKey = "global"
): Promise<{ catalog: any[]; genres: any[] }> {
  const ck = `${ownerKey}::cat::${repoUrl}::${providerValue}`;
  if (!forceRefresh) {
    const hit = cacheGet(ck, 900000);
    if (hit) return hit;
  }
  const res = await runVega("catalog", repoUrl, providerValue, ["catalog"]);
  const out =
    res && typeof res === "object"
      ? { catalog: res.catalog || [], genres: res.genres || [] }
      : { catalog: [], genres: [] };
  if (out.catalog.length || out.genres.length) cacheSet(ck, out);
  return out;
}

export async function getPosts(
  repoUrl: string,
  providerValue: string,
  filterStr = "",
  page = 1,
  forceRefresh = false,
  ownerKey = "global"
): Promise<any[]> {
  let actualFilter = filterStr || "";
  if (!actualFilter) {
    try {
      const catRes = await getCatalog(repoUrl, providerValue, false, ownerKey);
      if (catRes.catalog?.[0]?.filter) {
        actualFilter = String(catRes.catalog[0].filter);
      }
    } catch {
      // ignore
    }
  }
  if (!actualFilter) {
    const pvLow = (providerValue || "").toLowerCase();
    if (pvLow === "autoembed") actualFilter = "/top/catalog/movie/top.json";
    else if (pvLow === "kisskh") {
      actualFilter = "/api/DramaList/List?type=0&sub=0&country=0&status=0&order=2";
    }
  }
  const ck = `${ownerKey}::posts::${repoUrl}::${providerValue}::${actualFilter}::${page}`;
  if (!forceRefresh) {
    const hit = cacheGet(ck, 600000);
    if (hit) return hit;
  }
  const res = await runVega("posts", repoUrl, providerValue, ["posts", "catalog"], {
    filter: actualFilter,
    page,
  });
  const out = Array.isArray(res) ? res : [];
  if (out.length) cacheSet(ck, out);
  return out;
}

export async function searchPosts(
  repoUrl: string,
  providerValue: string,
  query: string,
  page = 1,
  forceRefresh = false,
  ownerKey = "global"
): Promise<any[]> {
  const ck = `${ownerKey}::search::${repoUrl}::${providerValue}::${query.trim().toLowerCase()}::${page}`;
  if (!forceRefresh) {
    const hit = cacheGet(ck, 300000);
    if (hit) return hit;
  }
  const res = await runVega("search", repoUrl, providerValue, ["posts"], {
    query,
    page,
  });
  const out = Array.isArray(res) ? res : [];
  if (out.length) cacheSet(ck, out);
  return out;
}

export async function getMeta(
  repoUrl: string,
  providerValue: string,
  link: string,
  forceRefresh = false,
  ownerKey = "global"
): Promise<Record<string, any>> {
  const ck = `${ownerKey}::meta::${repoUrl}::${providerValue}::${link}`;
  if (!forceRefresh) {
    const hit = cacheGet(ck, 900000);
    if (hit) return hit;
  }
  const res = await runVega("meta", repoUrl, providerValue, ["meta"], { link });
  const out = res && typeof res === "object" ? res : {};
  if (out.title || (Array.isArray(out.linkList) && out.linkList.length)) {
    cacheSet(ck, out);
  }
  return out;
}

export async function getEpisodes(
  repoUrl: string,
  providerValue: string,
  url: string,
  forceRefresh = false,
  ownerKey = "global"
): Promise<any[]> {
  const ck = `${ownerKey}::eps::${repoUrl}::${providerValue}::${url}`;
  if (!forceRefresh) {
    const hit = cacheGet(ck, 900000);
    if (hit) return hit;
  }
  const res = await runVega("episodes", repoUrl, providerValue, ["episodes"], { url });
  const out = Array.isArray(res) ? res : [];
  if (out.length) cacheSet(ck, out);
  return out;
}

// ── Fixed Season & Episode Matching (Fixes "Episode 1 - 720p" / "S01E01 - 1080p" bugs) ──

const RESOLUTION_NUMS = new Set([240, 360, 480, 540, 720, 1080, 1440, 2160]);

export function extractSeasonNumber(text: string): number | null {
  const s = String(text || "").trim();
  if (!s) return null;
  const m =
    s.match(/\bseason\s*[-._ ]*0*(\d{1,2})\b/i) ||
    s.match(/\bs0*(\d{1,2})\s*[-._ ]*e0*\d+/i) ||
    s.match(/\bs0*(\d{1,2})\b/i);
  return m ? Number(m[1]) : null;
}

export function extractEpisodeNumber(text: string): number | null {
  const s = String(text || "").trim();
  if (!s) return null;

  // Match S01E05 or Episode 05 or Ep. 5 or E05
  const m = s.match(
    /\b(?:s\d{1,2}\s*[-._ ]*)?(?:episode|ep\.?|e)\s*[-._ ]*0*(\d{1,4})\b(?:\s*[-–—]\s*0*(\d{1,4})\b)?/i
  );
  if (m) {
    const first = Number(m[1]);
    const second = m[2] ? Number(m[2]) : null;
    // Only reject if it's clearly a multi-episode range pack like "Ep 1-10" (NOT "Episode 1 - 720p" or "Ep 1 - 2024")
    if (
      second !== null &&
      second > first &&
      second <= 200 &&
      !RESOLUTION_NUMS.has(second) &&
      !(second >= 1900 && second <= 2100)
    ) {
      return null;
    }
    return first;
  }

  const m2 = s.match(/^\s*0*(\d{1,4})\b/);
  if (m2) {
    const n = Number(m2[1]);
    if (!RESOLUTION_NUMS.has(n) && !(n >= 1900 && n <= 2100)) return n;
  }
  return null;
}

function normEpTitle(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function getItemLink(it: any): string {
  return String(
    it?.link || it?.directLinks?.[0]?.link || it?.episodesLink || ""
  ).trim();
}

function findMatchingEpisode(
  items: any[],
  targetEpNum: number | null,
  targetTitle: string
): any | null {
  if (!Array.isArray(items) || !items.length) return null;

  // 1. Exact episode number match
  if (targetEpNum !== null) {
    for (const it of items) {
      if (!it || typeof it !== "object" || !getItemLink(it)) continue;
      if (extractEpisodeNumber(it.title || "") === targetEpNum) return it;
    }
  }

  // 2. Normalized title match
  const normTarget = normEpTitle(targetTitle);
  if (normTarget.length >= 4) {
    for (const it of items) {
      if (!it || typeof it !== "object" || !getItemLink(it)) continue;
      const normIt = normEpTitle(it.title || "");
      if (
        normIt &&
        (normIt === normTarget ||
          normIt.includes(normTarget) ||
          normTarget.includes(normIt))
      ) {
        return it;
      }
    }
  }

  // 3. Ordinal fallback when episode list is sequential (e.g. generic titles "Link 1", "Link 2")
  if (targetEpNum !== null && targetEpNum >= 1 && targetEpNum <= items.length) {
    const cand = items[targetEpNum - 1];
    if (cand && getItemLink(cand)) {
      const candNum = extractEpisodeNumber(cand.title || "");
      if (candNum === null || candNum === targetEpNum) return cand;
    }
  }

  return null;
}

function cleanSearchQuery(title: string): string {
  let s = String(title || "").trim();
  if (!s) return "";
  s = s.replace(/[\[(].*?[\])]/g, " ");
  s = s.replace(
    /\b(480p|720p|1080p|2160p|4k|web-dl|webrip|bluray|hdrip|dual\s+audio|hindi|english|x264|x265|hevc|10bit|esub|season\s*\d+|episode\s*\d+)\b.*/i,
    ""
  );
  s = s.replace(/[^a-zA-Z0-9\s:'&-]+/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  if (!s) {
    const words = String(title || "").match(/[a-zA-Z0-9]+/g) || [];
    s = words.slice(0, 3).join(" ");
  }
  return s;
}

function pickBestSearchPost(posts: any[], query: string): any | null {
  const qWords = normEpTitle(query).split(" ").filter(Boolean);
  if (!qWords.length) return posts?.[0] || null;
  let best: any = null;
  let bestScore = -1;
  for (const post of (posts || []).slice(0, 8)) {
    if (!post || typeof post !== "object" || !post.link) continue;
    const pNorm = normEpTitle(post.title || "");
    const pWords = pNorm.split(" ").filter(Boolean);
    if (!pWords.length) continue;
    const matchedCount = qWords.filter((w) => pWords.includes(w)).length;
    if (matchedCount < Math.ceil(qWords.length * 0.7)) continue;
    const score =
      matchedCount * 40 +
      (pNorm.startsWith(qWords.join(" ")) ? 50 : 0) -
      pWords.length;
    if (score > bestScore) {
      bestScore = score;
      best = post;
    }
  }
  return best;
}

export async function getStreams(
  repoUrl: string,
  providerValue: string,
  link: string,
  mediaType = "movie",
  probe = true
): Promise<StreamItem[]> {
  let rawRes: any[] = [];
  try {
    const res = await runVega("stream", repoUrl, providerValue, ["stream"], {
      link,
      type: mediaType,
    });
    rawRes = Array.isArray(res) ? res : [];
  } catch {
    rawRes = [];
  }

  // Fallback to direct host extractor if scraper module errored or returned nothing
  if (!rawRes.length && isExtractableHostUrl(link)) {
    rawRes = await extractDirectFromHostUrl(link);
  }

  const streams: StreamItem[] = [];
  for (const s of rawRes) {
    if (!s || typeof s !== "object" || !s.link) continue;
    const [cleanLink, pipedHdrs] = splitUrlAndHeaders(s.link);
    if (!cleanLink) continue;
    const item: StreamItem = { ...s, link: cleanLink };
    if (Object.keys(pipedHdrs).length) {
      item.headers = { ...pipedHdrs, ...(item.headers || {}) };
    }
    streams.push(item);
  }

  if (probe && streams.length) {
    const preferH264 =
      database.getSetting("prefer_h264", "true").toLowerCase() === "true";
    return filterAndRankPlayable(streams, preferH264);
  }
  return streams;
}

export async function resolveWithAutoFallback(opts: {
  repoUrl: string;
  scraperValue: string;
  initialLink: string;
  mediaType?: string;
  meta?: Record<string, any> | null;
  itemTitle?: string;
  movieTitle?: string;
  seasonTitle?: string;
  ownerKey?: string;
}): Promise<Record<string, any>> {
  const {
    repoUrl,
    scraperValue,
    initialLink,
    mediaType = "movie",
    meta = null,
    itemTitle = "",
    movieTitle = "",
    seasonTitle = "",
    ownerKey = "global",
  } = opts;

  const tried: string[] = [];
  let lastResort: Record<string, any> | null = null;
  const deadline = Date.now() + 50000;
  const preferH264 =
    database.getSetting("prefer_h264", "true", ownerKey).toLowerCase() === "true";
  const isSeries = String(mediaType || "").toLowerCase() === "series";
  const targetEpNum = isSeries ? extractEpisodeNumber(itemTitle) : null;
  const targetSeason = isSeries
    ? extractSeasonNumber(seasonTitle) ??
      extractSeasonNumber(itemTitle) ??
      extractSeasonNumber(movieTitle)
    : null;

  const tryResolve = async (
    scraper: string,
    targetLink: string,
    tType: string,
    srvTitle: string,
    isFb: boolean
  ): Promise<Record<string, any> | null> => {
    if (Date.now() >= deadline && lastResort) return null;
    try {
      const raw = await getStreams(repoUrl, scraper, targetLink, tType, false);
      if (!raw.length) return null;
      const playable = await filterAndRankPlayable(raw, preferH264);
      if (playable.length) {
        return {
          streams: playable,
          server_title: srvTitle,
          provider_value: scraper,
          is_fallback: isFb,
        };
      }
      if (!lastResort) {
        lastResort = {
          streams: raw,
          server_title: srvTitle,
          provider_value: scraper,
          is_fallback: isFb,
        };
      }
    } catch (err: any) {
      tried.push(`${srvTitle}: ${err?.message || err}`);
    }
    return null;
  };

  // 1. Try the exact requested link first
  const directHit = await tryResolve(
    scraperValue,
    initialLink,
    mediaType,
    itemTitle || "Direct Link",
    false
  );
  if (directHit) return directHit;

  const serverSortKey = (srv: any): [number, number] => {
    const t = String(srv?.title || "").toLowerCase();
    let seasonPenalty = 0;
    if (isSeries && targetSeason !== null) {
      const srvSeason = extractSeasonNumber(t);
      if (srvSeason !== null && srvSeason !== targetSeason) seasonPenalty = 10;
    }
    let qualityRank = 1;
    if (/(10bit|10-bit|hevc|x265|h265)/i.test(t)) qualityRank = 2;
    else if (t.includes("720p") || t.includes("1080p")) qualityRank = 0;
    return [seasonPenalty, qualityRank];
  };

  const searchMetaServers = async (
    scraper: string,
    srcMeta: Record<string, any> | null,
    skipLink: string,
    isFb: boolean,
    maxServers?: number
  ): Promise<Record<string, any> | null> => {
    let linkList = [...((srcMeta?.linkList as any[]) || [])].sort((a, b) => {
      const ka = serverSortKey(a);
      const kb = serverSortKey(b);
      return ka[0] - kb[0] || ka[1] - kb[1];
    });
    if (maxServers) linkList = linkList.slice(0, maxServers);

    for (const server of linkList) {
      if (Date.now() >= deadline) break;
      const srvLabel = server?.title || "Fallback Server";
      if (isSeries) {
        // Avoid cross-season mismatch if server explicitly names another season
        if (targetSeason !== null) {
          const srvSeason = extractSeasonNumber(srvLabel);
          if (srvSeason !== null && srvSeason !== targetSeason) continue;
        }
        const dls = Array.isArray(server?.directLinks) ? server.directLinks : [];
        const dl =
          targetEpNum !== null || itemTitle
            ? findMatchingEpisode(dls, targetEpNum, itemTitle)
            : dls[0] || null;
        if (dl) {
          const dlLink = String(dl.link || "").trim();
          if (dlLink && dlLink !== skipLink) {
            const res = await tryResolve(
              scraper,
              dlLink,
              dl.type || mediaType,
              srvLabel,
              isFb
            );
            if (res) return res;
          }
        }
        const epUrl = String(server?.episodesLink || "").trim();
        if (epUrl && (targetEpNum !== null || itemTitle)) {
          try {
            const eps = await getEpisodes(repoUrl, scraper, epUrl, false, ownerKey);
            const ep = findMatchingEpisode(eps, targetEpNum, itemTitle);
            if (ep) {
              const epLink = getItemLink(ep);
              if (epLink && epLink !== skipLink) {
                const epType =
                  !ep.link && !ep.directLinks && ep.episodesLink ? "series" : mediaType;
                const res = await tryResolve(
                  scraper,
                  epLink,
                  epType,
                  `${srvLabel} • ${ep.title || itemTitle}`.replace(/^ • | • $/g, ""),
                  isFb
                );
                if (res) return res;
              }
            }
          } catch (err: any) {
            tried.push(`${srvLabel} episodes: ${err?.message || err}`);
          }
        }
      } else {
        for (const dl of server?.directLinks || []) {
          const dlLink = String(dl?.link || "").trim();
          if (!dlLink || dlLink === skipLink) continue;
          const res = await tryResolve(
            scraper,
            dlLink,
            dl.type || mediaType,
            srvLabel || dl.title || "Fallback Server",
            isFb
          );
          if (res) return res;
        }
      }
    }
    return null;
  };

  // 2. Try alternate servers on the same scraper's metadata
  const sameMetaHit = await searchMetaServers(scraperValue, meta, initialLink, true);
  if (sameMetaHit) return sameMetaHit;

  // 3. Cross-extension fallback across installed (and popular manifest) scrapers
  const searchTitle = cleanSearchQuery(movieTitle || meta?.title || "");
  if (searchTitle && (!isSeries || targetEpNum !== null || itemTitle)) {
    const priority = [
      "vega",
      "drive",
      "moviesmod",
      "uhdmovies",
      "hdhub",
      "hdhub4u",
      "topmovies",
      "1cinevood",
      "katmovie",
      "multi",
      "movieboxweb",
      "autoembed",
    ];
    let candidates = database
      .getInstalledExtensions(ownerKey)
      .filter((s) => s && s.toLowerCase() !== scraperValue.toLowerCase());

    if (candidates.length < 3) {
      try {
        const manifest = await fetchManifest(repoUrl);
        for (const m of manifest) {
          if (
            !m.disabled &&
            m.value &&
            m.value.toLowerCase() !== scraperValue.toLowerCase() &&
            priority.includes(m.value.toLowerCase()) &&
            !candidates.includes(m.value)
          ) {
            candidates.push(m.value);
          }
        }
      } catch {
        // ignore
      }
    }

    candidates.sort((a, b) => {
      const ia = priority.indexOf(a.toLowerCase());
      const ib = priority.indexOf(b.toLowerCase());
      return (ia === -1 ? priority.length : ia) - (ib === -1 ? priority.length : ib);
    });

    for (const altScraper of candidates.slice(0, 5)) {
      if (Date.now() >= deadline) break;
      try {
        const posts = await searchPosts(repoUrl, altScraper, searchTitle, 1, false, ownerKey);
        const post = pickBestSearchPost(posts, searchTitle);
        if (!post?.link) continue;
        const altMeta = await getMeta(repoUrl, altScraper, post.link, false, ownerKey);
        const hit = await searchMetaServers(altScraper, altMeta, initialLink, true, 3);
        if (hit) {
          hit.server_title = `${altScraper} • ${hit.server_title}`;
          return hit;
        }
      } catch (err: any) {
        tried.push(`${altScraper}: ${err?.message || err}`);
      }
    }
  }

  // 4. Last-resort unprobed streams
  if (lastResort?.streams?.length) {
    lastResort.streams = await enrichStreamSizes(lastResort.streams);
    return lastResort;
  }

  // 5. Direct host extraction or direct media URL fallback
  if (isExtractableHostUrl(initialLink)) {
    const directHostStreams = await extractDirectFromHostUrl(initialLink);
    if (directHostStreams.length) {
      return {
        streams: await enrichStreamSizes(directHostStreams),
        server_title: "Direct Host Extractor",
        provider_value: scraperValue,
        is_fallback: true,
      };
    }
  }

  if (
    isDirectMediaUrl(initialLink) &&
    !initialLink.toLowerCase().includes("pixeldrain") &&
    !initialLink.toLowerCase().includes("pdrain")
  ) {
    const directStreams = await enrichStreamSizes([
      {
        server: "Direct",
        link: initialLink,
        headers: {},
        type: initialLink.toLowerCase().includes(".m3u8") ? "m3u8" : "mp4",
      },
    ]);
    return {
      streams: directStreams,
      server_title: "Direct Link",
      provider_value: scraperValue,
      is_fallback: false,
    };
  }

  const errMsg = isSeries
    ? "No playable streams found for this episode."
    : "No playable live streams found across servers.";
  return { streams: [], error: errMsg, tried };
}
