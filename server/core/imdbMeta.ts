import { CHROME_UA } from "./streamSelector.js";

const imdbCache = new Map<string, { data: Record<string, any>; at: number }>();
const actorImgCache = new Map<string, { url: string; at: number }>();
const personCache = new Map<string, { data: Record<string, any>; at: number }>();
const ytTrailerCache = new Map<string, { id: string; at: number }>();
const IMDB_TTL_MS = 24 * 3600 * 1000;

function cleanTitleForSearch(title: string): string {
  return String(title || "")
    .replace(/\(\d{4}\)/g, " ")
    .replace(
      /\b(1080p|720p|480p|2160p|4k|web-dl|hdrip|bluray|hindi|english|dual audio|season\s*\d+|s\d+).*$/i,
      ""
    )
    .replace(/[\[\]|_•–—]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractYtId(val: string): string {
  const s = String(val || "").trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  const m = s.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : "";
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 3500
): Promise<any | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": CHROME_UA, ...headers },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function fetchTextWithTimeout(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 4000
): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": CHROME_UA, ...headers },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!r.ok) return "";
    return await r.text();
  } catch {
    return "";
  } finally {
    clearTimeout(t);
  }
}

async function fetchCinemetaById(imdbId: string, mediaType = "movie"): Promise<Record<string, any>> {
  const primary = String(mediaType || "").toLowerCase() === "series" ? "series" : "movie";
  const alt = primary === "series" ? "movie" : "series";
  for (const kind of [primary, alt]) {
    const data = await fetchJsonWithTimeout(
      `https://v3-cinemeta.strem.io/meta/${kind}/${encodeURIComponent(imdbId)}.json`,
      {},
      3500
    );
    const meta = data?.meta;
    if (meta && typeof meta === "object" && (meta.imdbRating || meta.name)) {
      return meta;
    }
  }
  return {};
}

async function searchCinemetaByTitle(title: string, mediaType = "movie"): Promise<Record<string, any>> {
  const clean = cleanTitleForSearch(title);
  if (clean.length < 2) return {};
  const primary = String(mediaType || "").toLowerCase() === "series" ? "series" : "movie";
  const alt = primary === "series" ? "movie" : "series";
  for (const kind of [primary, alt]) {
    const data = await fetchJsonWithTimeout(
      `https://v3-cinemeta.strem.io/catalog/${kind}/top/search=${encodeURIComponent(clean)}.json`,
      {},
      3500
    );
    const first = data?.metas?.[0];
    if (first && typeof first === "object") {
      const cid =
        first.imdb_id ||
        (String(first.id || "").startsWith("tt") ? String(first.id) : "");
      if (cid) {
        const full = await fetchCinemetaById(cid, kind);
        return Object.keys(full).length ? full : first;
      }
      return first;
    }
  }
  return {};
}

export async function searchYoutubeTrailer(title: string, year = ""): Promise<string> {
  const clean = cleanTitleForSearch(title);
  if (clean.length < 2) return "";
  const sm = String(title || "").match(/\b(season\s*\d+)\b/i);
  const seasonPart =
    sm && !clean.toLowerCase().includes(sm[1].toLowerCase()) ? ` ${sm[1]}` : "";
  const yrPart =
    year && /^\d{4}/.test(String(year)) && !clean.includes(String(year).slice(0, 4))
      ? ` ${String(year).slice(0, 4)}`
      : "";
  const query = `${clean}${seasonPart}${yrPart} official trailer`.trim();
  const ck = query.toLowerCase();
  const hit = ytTrailerCache.get(ck);
  if (hit && Date.now() - hit.at < IMDB_TTL_MS) return hit.id;

  const html = await fetchTextWithTimeout(
    `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
    {
      "Accept-Language": "en-US,en;q=0.9",
      Cookie: "CONSENT=YES+cb.20210328-17-p0.en+FX+667",
    },
    5000
  );
  if (html) {
    const m =
      html.match(/"videoRenderer"\s*:\s*\{\s*"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/) ||
      html.match(/"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/);
    if (m) {
      ytTrailerCache.set(ck, { id: m[1], at: Date.now() });
      return m[1];
    }
  }
  return "";
}

async function lookupImdbPerson(name: string): Promise<[string, string]> {
  const clean = String(name || "").trim();
  if (clean.length < 2) return ["", ""];
  const ck = clean.toLowerCase();
  const firstCh = ck.replace(/[^a-z0-9]/g, "");
  const prefix = firstCh ? firstCh[0] : "a";
  const data = await fetchJsonWithTimeout(
    `https://v3.sg.media-imdb.com/suggestion/${prefix}/${encodeURIComponent(clean)}.json`,
    {},
    2500
  );
  for (const item of data?.d || []) {
    const pid = String(item?.id || "");
    if (pid.startsWith("nm")) {
      let imgUrl = "";
      if (item?.i?.imageUrl) {
        imgUrl = String(item.i.imageUrl).replace(/_V1_.*\.jpg$/, "_V1_FMjpg_UX400_.jpg");
      }
      actorImgCache.set(ck, { url: imgUrl, at: Date.now() });
      return [pid, imgUrl];
    }
  }
  return ["", ""];
}

async function fetchActorPortrait(name: string): Promise<string> {
  const clean = String(name || "").trim();
  if (clean.length < 2) return "";
  const ck = clean.toLowerCase();
  const hit = actorImgCache.get(ck);
  if (hit && Date.now() - hit.at < IMDB_TTL_MS) return hit.url;
  const [, imgUrl] = await lookupImdbPerson(clean);
  actorImgCache.set(ck, { url: imgUrl, at: Date.now() });
  return imgUrl;
}

export async function fetchImdbInfo(
  imdbId = "",
  title = "",
  mediaType = "movie"
): Promise<Record<string, any>> {
  const idMatch = String(imdbId || "").match(/(tt\d{6,10})/i);
  const imdbClean = idMatch ? idMatch[1].toLowerCase() : "";
  const cacheKey = imdbClean
    ? `id::${imdbClean}`
    : `q::${cleanTitleForSearch(title).toLowerCase()}::${mediaType}`;
  const cached = imdbCache.get(cacheKey);
  if (cached && Date.now() - cached.at < IMDB_TTL_MS) return cached.data;

  const raw = imdbClean
    ? await fetchCinemetaById(imdbClean, mediaType)
    : await searchCinemetaByTitle(title, mediaType);
  if (!raw || !Object.keys(raw).length) return {};

  let rating = String(raw.imdbRating || "").trim();
  if (["n/a", "none", "0", "0.0"].includes(rating.toLowerCase())) rating = "";

  let trailerId = "";
  for (const tr of raw.trailers || []) {
    const yt = extractYtId(tr?.source || tr?.ytId || "");
    if (yt) {
      trailerId = yt;
      break;
    }
  }
  if (!trailerId) {
    for (const tr of raw.trailerStreams || []) {
      const yt = extractYtId(tr?.ytId || "");
      if (yt) {
        trailerId = yt;
        break;
      }
    }
  }

  const stills: string[] = [];
  const bg = String(raw.background || "").trim();
  if (bg) stills.push(bg);
  const episodeMeta: Record<string, any> = {};
  for (const v of raw.videos || []) {
    if (!v || typeof v !== "object") continue;
    const thumb = String(v.thumbnail || "").trim();
    if (thumb && !stills.includes(thumb) && stills.length < 9) stills.push(thumb);
    const epNum = v.episode ?? v.number;
    const seasonNum = v.season;
    if (epNum !== undefined && epNum !== null) {
      const key =
        seasonNum !== undefined && seasonNum !== null
          ? `s${seasonNum}e${epNum}`
          : `e${epNum}`;
      const epInfo = {
        title: String(v.name || v.title || "").trim(),
        overview: String(v.overview || v.description || "").trim(),
        thumbnail: thumb,
        season: seasonNum,
        episode: epNum,
      };
      episodeMeta[key] = epInfo;
      if (!episodeMeta[`e${epNum}`]) episodeMeta[`e${epNum}`] = epInfo;
    }
  }

  const baseCast: string[] = (raw.cast || []).slice(0, 6).filter(Boolean).map(String);
  const directors: string[] = (raw.director || raw.writer || [])
    .slice(0, 3)
    .filter(Boolean)
    .map(String);

  const castDetails = await Promise.all(
    baseCast.map(async (name) => ({
      name,
      character: "",
      image: await fetchActorPortrait(name),
    }))
  );
  const crewDetails = await Promise.all(
    directors.map(async (name) => ({
      name,
      character: "Director",
      image: await fetchActorPortrait(name),
    }))
  );

  const info: Record<string, any> = {
    imdbId: raw.imdb_id || raw.id || imdbClean,
    imdbRating: rating,
    releaseDate: String(raw.released || "").trim(),
    year: String(raw.releaseInfo || raw.year || "").trim(),
    runtime: String(raw.runtime || "").trim(),
    genres: (raw.genres || raw.genre || []).slice(0, 5).filter(Boolean).map(String),
    cast: baseCast,
    castDetails,
    crewDetails,
    director: directors,
    background: bg,
    synopsis: String(raw.description || "").trim(),
    trailerId,
    screenshots: stills.slice(0, 8),
    episodeMeta,
  };
  imdbCache.set(cacheKey, { data: info, at: Date.now() });
  return info;
}

export async function enrichMeta(
  meta: Record<string, any>,
  fallbackTitle = ""
): Promise<Record<string, any>> {
  if (!meta || typeof meta !== "object") return {};
  const out = { ...meta };
  try {
    const info = await fetchImdbInfo(
      out.imdbId || "",
      out.title || fallbackTitle,
      out.type || "movie"
    );
    if (info && Object.keys(info).length) {
      for (const field of [
        "imdbRating",
        "imdbId",
        "releaseDate",
        "year",
        "runtime",
        "genres",
        "cast",
        "castDetails",
        "crewDetails",
        "director",
        "background",
        "synopsis",
        "trailerId",
        "episodeMeta",
      ]) {
        if (info[field] && !out[field]) out[field] = info[field];
      }
      const existingShots = (Array.isArray(out.screenshots) ? out.screenshots : []).filter(
        (s: any) => typeof s === "string" && /^https?:\/\//i.test(s)
      );
      for (const s of info.screenshots || []) {
        if (!existingShots.includes(s)) existingShots.push(s);
      }
      if (existingShots.length) out.screenshots = existingShots.slice(0, 8);
    }
  } catch {
    // non-fatal metadata enrichment
  }
  return out;
}

export async function fetchPersonInfo(
  name: string,
  roleHint = ""
): Promise<Record<string, any>> {
  const clean = String(name || "").trim();
  if (clean.length < 2) return {};
  const ck = clean.toLowerCase();
  const hit = personCache.get(ck);
  if (hit && Date.now() - hit.at < IMDB_TTL_MS) return hit.data;

  const [imdbPair, wiki, tvmCredits] = await Promise.all([
    lookupImdbPerson(clean),
    fetchJsonWithTimeout(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean.replace(/\s+/g, "_"))}`,
      { "User-Agent": "IPTVMinePro/1.0" },
      3000
    ),
    (async () => {
      const search = await fetchJsonWithTimeout(
        `https://api.tvmaze.com/search/people?q=${encodeURIComponent(clean)}`,
        {},
        3000
      );
      const pid = search?.[0]?.person?.id;
      if (!pid) return [];
      const credits: any[] = [];
      for (const ep of ["castcredits", "crewcredits"]) {
        const list = await fetchJsonWithTimeout(
          `https://api.tvmaze.com/people/${pid}/${ep}?embed=show`,
          {},
          3000
        );
        for (const item of list || []) {
          const show = item?._embedded?.show;
          if (!show?.name) continue;
          const imdbId = String(show?.externals?.imdb || "");
          credits.push({
            title: String(show.name),
            year: String(show.premiered || "").slice(0, 4),
            imdbId,
            poster:
              show?.image?.medium ||
              show?.image?.original ||
              (imdbId ? `https://images.metahub.space/poster/small/${imdbId}/img` : ""),
            type: "series",
            role: String(item.type || (ep === "castcredits" ? "Actor" : "Crew")),
          });
        }
      }
      return credits;
    })(),
  ]);

  const [nmId, imdbImg] = imdbPair;
  const wikiThumb = wiki?.thumbnail?.source || wiki?.originalimage?.source || "";
  const info = {
    name: clean,
    imdbId: nmId,
    image: imdbImg || wikiThumb || "",
    subtitle: (wiki?.type !== "disambiguation" && wiki?.description) || roleHint.trim(),
    born: "",
    birthPlace: "",
    bio: (wiki?.type !== "disambiguation" && wiki?.extract) || "",
    credits: tvmCredits.slice(0, 36),
  };
  personCache.set(ck, { data: info, at: Date.now() });
  return info;
}
