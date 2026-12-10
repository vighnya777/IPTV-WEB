import { Router, type Request, type Response } from "express";
import * as security from "../auth/security.js";
import * as streamGuard from "../auth/streamGuard.js";
import * as database from "../core/database.js";
import * as imdbMeta from "../core/imdbMeta.js";
import * as m3uParser from "../core/m3uParser.js";
import * as vegaRunner from "../core/vegaRunner.js";

const router = Router();

function transformLinkList(
  linkList: any[] | null | undefined,
  fn: (val: string) => string | null
): any[] {
  const out: any[] = [];
  for (const srv of linkList || []) {
    if (!srv || typeof srv !== "object") continue;
    const srvCopy: Record<string, any> = { ...srv };
    if (srvCopy.episodesLink) {
      const transformed = fn(String(srvCopy.episodesLink));
      srvCopy.episodesLink = transformed || "";
    }
    if (Array.isArray(srvCopy.directLinks)) {
      const newDls: any[] = [];
      for (const dl of srvCopy.directLinks) {
        if (!dl || typeof dl !== "object") continue;
        const dlCopy = { ...dl };
        if (dlCopy.link) {
          const transformed = fn(String(dlCopy.link));
          if (transformed === null) continue;
          dlCopy.link = transformed;
        }
        newDls.push(dlCopy);
      }
      srvCopy.directLinks = newDls;
    }
    out.push(srvCopy);
  }
  return out;
}

function transformMetaLinks(
  meta: Record<string, any> | null | undefined,
  fn: (val: string) => string | null
): Record<string, any> | null {
  if (!meta || typeof meta !== "object") return meta || null;
  const copy = { ...meta };
  if (Array.isArray(copy.linkList)) {
    copy.linkList = transformLinkList(copy.linkList, fn);
  }
  return copy;
}

function sealEpisodeList(eps: any[] | null | undefined): any[] {
  const out: any[] = [];
  for (const ep of eps || []) {
    if (!ep || typeof ep !== "object") continue;
    const epCopy: Record<string, any> = { ...ep };
    if (epCopy.link) {
      epCopy.link = streamGuard.sealRef(String(epCopy.link));
    }
    if (Array.isArray(epCopy.directLinks)) {
      epCopy.directLinks = epCopy.directLinks.map((dl: any) =>
        dl && typeof dl === "object" && dl.link
          ? { ...dl, link: streamGuard.sealRef(String(dl.link)) }
          : dl
      );
    }
    out.push(epCopy);
  }
  return out;
}

async function searchVodExtensions(
  rawQ: string,
  owner: string,
  maxScrapers = 12
): Promise<any[]> {
  const matchedMovies: any[] = [];
  const vegaProviders = database.listProviders("VEGA", true, owner);
  const installed = new Set(database.getInstalledExtensions(owner));
  if (!vegaProviders.length || !installed.size || rawQ.length < 2) {
    return matchedMovies;
  }

  const selectedUrl = database.getSetting("selected_vega_provider", "", owner);
  const provider =
    vegaProviders.find((p) => p.url === selectedUrl) || vegaProviders[0];
  let scrapers: any[] = [];
  try {
    const manifest = await vegaRunner.fetchManifest(provider.url);
    scrapers = manifest
      .filter((m) => installed.has(m.value))
      .slice(0, maxScrapers);
  } catch {
    scrapers = Array.from(installed)
      .slice(0, maxScrapers)
      .map((v) => ({ value: v, display_name: v }));
  }

  const settled = await Promise.allSettled(
    scrapers.map(async (scr) => {
      const items = await vegaRunner.searchPosts(
        provider.url,
        scr.value,
        rawQ,
        1,
        false,
        owner
      );
      return (items || [])
        .slice(0, 15)
        .filter((it: any) => it && typeof it === "object" && it.link)
        .map((it: any) => ({
          title: it.title || "Untitled",
          image: it.image || "",
          link: it.link,
          provider_url: provider.url,
          scraper_value: scr.value,
          scraper_name: scr.display_name || scr.value,
        }));
    })
  );

  for (const res of settled) {
    if (res.status === "fulfilled" && Array.isArray(res.value)) {
      matchedMovies.push(...res.value);
    }
  }
  return matchedMovies;
}

router.get("/api/movies/home", async (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const force = req.query.refresh === "1";
  const vegaProviders = database.listProviders("VEGA", true, owner);
  if (!vegaProviders.length) {
    res.json({
      rows: [],
      scraper: null,
      error: "Add a Vega Movies provider in Settings.",
    });
    return;
  }

  const selectedUrl = database.getSetting("selected_vega_provider", "", owner);
  const provider =
    vegaProviders.find((p) => p.url === selectedUrl) || vegaProviders[0];
  const installed = new Set(database.getInstalledExtensions(owner));
  if (!installed.size) {
    res.json({
      rows: [],
      scraper: null,
      error: "Install at least one extension in Settings > Extensions.",
    });
    return;
  }

  let manifest: any[] = [];
  try {
    manifest = await vegaRunner.fetchManifest(provider.url);
  } catch (err: any) {
    res.json({
      provider_url: provider.url,
      scraper: null,
      rows: [],
      error: err?.message || String(err),
    });
    return;
  }

  const installedScrapers = manifest.filter((m) => installed.has(m.value));
  const selectedExt = String(
    req.query.scraper || database.getSetting("selected_extension", "", owner) || ""
  ).trim();
  if (selectedExt) {
    installedScrapers.sort((a, b) =>
      a.value === selectedExt ? -1 : b.value === selectedExt ? 1 : 0
    );
  }

  const errors: string[] = [];
  for (const scraper of installedScrapers) {
    try {
      const catRes = await vegaRunner.getCatalog(
        provider.url,
        scraper.value,
        force,
        owner
      );
      const catalogs = (catRes.catalog || []).slice(0, 4);
      const rows: any[] = [];
      if (!catalogs.length) {
        const posts = await vegaRunner.getPosts(
          provider.url,
          scraper.value,
          "",
          1,
          force,
          owner
        );
        if (posts.length) {
          rows.push({ title: "Featured", filter: "", items: posts.slice(0, 15) });
        }
      } else {
        for (const cat of catalogs) {
          try {
            const posts = await vegaRunner.getPosts(
              provider.url,
              scraper.value,
              cat.filter || "",
              1,
              force,
              owner
            );
            if (posts.length) {
              rows.push({
                title: cat.title || "Movies",
                filter: cat.filter || "",
                items: posts.slice(0, 15),
              });
            }
          } catch {
            // continue to next catalog row
          }
        }
      }
      if (rows.length) {
        res.json({
          provider_url: provider.url,
          scraper,
          rows,
        });
        return;
      }
    } catch (err: any) {
      errors.push(`${scraper.display_name}: ${err?.message || err}`);
    }
  }

  res.json({
    provider_url: provider.url,
    scraper: installedScrapers[0] || null,
    rows: [],
    error: errors.join("; ") || "No content returned by installed extensions.",
  });
});

router.get("/api/movies/catalog", async (req: Request, res: Response) => {
  const providerUrl = String(req.query.provider_url || "").trim();
  const scraper = String(req.query.scraper || "").trim();
  if (!providerUrl || !scraper) {
    res.status(400).json({ error: "provider_url and scraper are required" });
    return;
  }
  try {
    const out = await vegaRunner.getCatalog(
      providerUrl,
      scraper,
      req.query.refresh === "1",
      security.getOwnerKey(req)
    );
    res.json(out);
  } catch (err: any) {
    res
      .status(502)
      .json({ catalog: [], genres: [], error: err?.message || String(err) });
  }
});

router.get("/api/movies/posts", async (req: Request, res: Response) => {
  const providerUrl = String(req.query.provider_url || "").trim();
  const scraper = String(req.query.scraper || "").trim();
  const filterStr = String(req.query.filter || "");
  const page = Number(req.query.page || 1) || 1;
  if (!providerUrl || !scraper) {
    res.status(400).json({ error: "provider_url and scraper are required" });
    return;
  }
  try {
    const items = await vegaRunner.getPosts(
      providerUrl,
      scraper,
      filterStr,
      page,
      req.query.refresh === "1",
      security.getOwnerKey(req)
    );
    res.json({ items, page });
  } catch (err: any) {
    res.status(502).json({ items: [], error: err?.message || String(err) });
  }
});

router.get("/api/movies/search", async (req: Request, res: Response) => {
  const providerUrl = String(req.query.provider_url || "").trim();
  const scraper = String(req.query.scraper || "").trim();
  const q = String(req.query.q || "").trim();
  const page = Number(req.query.page || 1) || 1;
  if (!providerUrl || !scraper || !q) {
    res.json({ items: [] });
    return;
  }
  try {
    const items = await vegaRunner.searchPosts(
      providerUrl,
      scraper,
      q,
      page,
      false,
      security.getOwnerKey(req)
    );
    res.json({ items });
  } catch (err: any) {
    res.status(502).json({ items: [], error: err?.message || String(err) });
  }
});

router.get("/api/movies/meta", async (req: Request, res: Response) => {
  const providerUrl = String(req.query.provider_url || "").trim();
  const scraper = String(req.query.scraper || "").trim();
  const link = String(req.query.link || "").trim();
  const fallbackTitle = String(req.query.title || "").trim();
  const force = req.query.refresh === "1";
  if (!providerUrl || !scraper || !link) {
    res.status(400).json({ error: "provider_url, scraper, and link are required" });
    return;
  }
  try {
    let meta = await vegaRunner.getMeta(
      providerUrl,
      scraper,
      link,
      force,
      security.getOwnerKey(req)
    );
    meta = await imdbMeta.enrichMeta(meta, fallbackTitle);
    res.json({ meta: transformMetaLinks(meta, streamGuard.sealRef) });
  } catch (err: any) {
    res.status(502).json({ meta: {}, error: err?.message || String(err) });
  }
});

router.get("/api/movies/episodes", async (req: Request, res: Response) => {
  const providerUrl = String(req.query.provider_url || "").trim();
  const scraper = String(req.query.scraper || "").trim();
  const rawUrl = String(req.query.url || "").trim();
  if (!providerUrl || !scraper || !rawUrl) {
    res.json({ episodes: [] });
    return;
  }
  const url = streamGuard.unsealRef(rawUrl);
  if (!url) {
    res.status(400).json({ episodes: [], error: "Invalid source token" });
    return;
  }
  try {
    const eps = await vegaRunner.getEpisodes(
      providerUrl,
      scraper,
      url,
      req.query.refresh === "1",
      security.getOwnerKey(req)
    );
    res.json({ episodes: sealEpisodeList(eps) });
  } catch (err: any) {
    res.status(502).json({ episodes: [], error: err?.message || String(err) });
  }
});

router.post("/api/movies/resolve-stream", async (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const providerUrl = String(data.provider_url || "").trim();
  const scraper = String(data.scraper || "").trim();
  const rawLink = String(data.link || "").trim();
  const mediaType = String(data.type || "movie");
  const meta = transformMetaLinks(data.meta, streamGuard.unsealRef);
  const itemTitle = String(data.title || "").trim();
  const movieTitle = String(data.movie_title || "").trim();
  const seasonTitle = String(data.season_title || "").trim();

  if (!providerUrl || !scraper || !rawLink) {
    res.status(400).json({ error: "provider_url, scraper, and link are required" });
    return;
  }
  const link = streamGuard.unsealRef(rawLink);
  if (!link) {
    res.status(400).json({ error: "Invalid or expired source token" });
    return;
  }

  try {
    const result = await vegaRunner.resolveWithAutoFallback({
      repoUrl: providerUrl,
      scraperValue: scraper,
      initialLink: link,
      mediaType,
      meta,
      itemTitle,
      movieTitle,
      seasonTitle,
      ownerKey: security.getOwnerKey(req),
    });

    let primaryTranscodeCandidate: Record<string, any> | null = null;
    for (const s of result.streams || []) {
      if (!s || typeof s !== "object") continue;
      const streamUrl = String(s.link || "").trim();
      if (/^https?:\/\//i.test(streamUrl)) {
        const isHls =
          streamUrl.toLowerCase().includes(".m3u8") ||
          String(s.type || "").toLowerCase() === "m3u8";
        const isZip =
          Boolean(s.is_zip_pack) ||
          streamUrl.toLowerCase().split("?")[0].includes(".zip");
        const tok = streamGuard.sealStream(streamUrl, s.headers || {});
        s.token = tok;
        s.link = `/api/proxy?t=${encodeURIComponent(tok)}`;
        s.alreadyProxied = true;
        if (isHls) s.is_hls = true;
        if (isZip) s.is_zip_pack = true;
        delete s.headers;

        if (!primaryTranscodeCandidate && !isHls && !isZip) {
          const isMkv =
            Boolean(s.is_mkv) ||
            String(s.type || "").toLowerCase() === "mkv" ||
            streamUrl.toLowerCase().split("?")[0].endsWith(".mkv");
          if (s.needs_transcode || isMkv) {
            primaryTranscodeCandidate = s;
          }
        }
      }
    }

    if (primaryTranscodeCandidate && Array.isArray(result.streams)) {
      const tcStream = {
        server: `Browser Compatible (MP4) • ${primaryTranscodeCandidate.server || "Direct"}`,
        link: `${primaryTranscodeCandidate.link}&transcode=1`,
        token: primaryTranscodeCandidate.token,
        type: "mp4",
        quality: primaryTranscodeCandidate.quality || "",
        size_bytes: primaryTranscodeCandidate.size_bytes,
        alreadyProxied: true,
        is_transcode: true,
        codec_hint: primaryTranscodeCandidate.codec_hint || "",
      };
      if (primaryTranscodeCandidate.needs_transcode) {
        // Put guaranteed browser-playable H.264+AAC MP4 first for HEVC/Dolby MKV files
        result.streams.unshift(tcStream);
      } else {
        // Keep fast direct stream first, with one-click Browser Compatible (MP4) right beside it
        result.streams.splice(1, 0, tcStream);
      }
    }
    res.json(result);
  } catch (err: any) {
    res.status(502).json({
      streams: [],
      error: err?.message || "Failed to resolve streams.",
    });
  }
});

router.get("/api/search", async (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const rawQ = String(req.query.q || "").trim();
  const q = rawQ.toLowerCase();
  if (!q) {
    res.json({ movies: [], channels: [], videos: [], history: [], bookmarks: [] });
    return;
  }

  const matchedMovies = await searchVodExtensions(rawQ, owner);

  const iptvProviders = database.listProviders("IPTV", true, owner);
  const matchedChannels: any[] = [];
  for (const prov of iptvProviders) {
    try {
      const chs = await m3uParser.fetchM3uChannels(
        prov.url,
        prov.name,
        prov.user_agent || ""
      );
      for (const c of chs) {
        if (
          String(c.name || "").toLowerCase().includes(q) ||
          String(c.group || "").toLowerCase().includes(q)
        ) {
          matchedChannels.push(c);
        }
      }
    } catch {
      // ignore failed playlist
    }
  }

  const videos = database
    .listProviders("VIDEO", true, owner)
    .filter((p) => p.name.toLowerCase().includes(q));
  const hist = database
    .listWatchHistory(50, owner)
    .filter((h) => h.title.toLowerCase().includes(q));
  const bms = database
    .listBookmarks(owner)
    .filter((b) => b.title.toLowerCase().includes(q));

  res.json({
    movies: matchedMovies.slice(0, 120),
    channels: matchedChannels.slice(0, 40),
    videos: videos.slice(0, 20),
    history: hist.slice(0, 20),
    bookmarks: bms.slice(0, 20),
  });
});

router.get("/api/movies/trailer", async (req: Request, res: Response) => {
  const title = String(req.query.title || "").trim();
  const year = String(req.query.year || "").trim();
  if (!title) {
    res.json({ trailerId: "" });
    return;
  }
  const vid = await imdbMeta.searchYoutubeTrailer(title, year);
  res.json({
    trailerId: vid,
    embedUrl: vid ? `https://www.youtube-nocookie.com/embed/${vid}?rel=0` : "",
    watchUrl: vid ? `https://www.youtube.com/watch?v=${vid}` : "",
  });
});

router.get("/api/movies/person", async (req: Request, res: Response) => {
  const name = String(req.query.name || "").trim();
  const role = String(req.query.role || "").trim();
  if (!name) {
    res.status(400).json({ error: "name is required" });
    return;
  }
  res.json({ person: await imdbMeta.fetchPersonInfo(name, role) });
});

router.get("/api/movies/credit-detail", async (req: Request, res: Response) => {
  const title = String(req.query.title || "").trim();
  const imdbId = String(req.query.imdb_id || "").trim();
  const mediaType = String(req.query.type || "movie").trim();
  const year = String(req.query.year || "").trim();
  if (!title && !imdbId) {
    res.status(400).json({ error: "title or imdb_id is required" });
    return;
  }

  const owner = security.getOwnerKey(req);
  const candidates = title ? await searchVodExtensions(title, owner) : [];
  if (candidates.length) {
    const norm = (s: string) =>
      String(s || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    const targetNorm = norm(title);

    const scoreItem = (item: any): [number, number, number] => {
      const tRaw = String(item.title || "").toLowerCase();
      const tClean = norm(tRaw.replace(/\b(19|20)\d{2}\b.*$/, ""));
      const exact =
        tClean === targetNorm || norm(tRaw).startsWith(targetNorm) ? 1 : 0;
      const contains = targetNorm && norm(tRaw).includes(targetNorm) ? 1 : 0;
      const yrHit = year && tRaw.includes(year) ? 1 : 0;
      return [exact, yrHit, contains];
    };

    candidates.sort((a, b) => {
      const sa = scoreItem(a);
      const sb = scoreItem(b);
      return sb[0] - sa[0] || sb[1] - sa[1] || sb[2] - sa[2];
    });
    const best = candidates[0];
    const bestScore = scoreItem(best);
    if (bestScore[0] || bestScore[2]) {
      res.json({
        match: {
          title: best.title,
          image: best.image || "",
          link: best.link,
          providerUrl: best.provider_url,
          scraperValue: best.scraper_value,
        },
      });
      return;
    }
  }

  const meta = await imdbMeta.enrichMeta(
    { title, imdbId, type: mediaType, year, linkList: [] },
    title
  );
  res.json({ meta });
});

export default router;
