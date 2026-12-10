import * as cheerio from "cheerio";
import { CHROME_UA, type StreamItem } from "./streamSelector.js";

export interface ExtractorHelpers {
  axios: any;
  fetchWithCookies: (url: string, init?: any) => Promise<Response>;
  commonHeaders: Record<string, string>;
}

const DIRECT_MEDIA_RE = /\.(mp4|mkv|webm|m3u8|mpd|ts)(\?|#|$)/i;
const HOST_EXTRACTABLE_RE =
  /(hubcloud|vcloud|hubdrive|gamerxyt|gdflix|gdtot|gofile|pixeldrain|buzzheavier|fastdl|supervideo|filepress|carnewz|cryptoinsights)/i;

export function isDirectMediaUrl(url: string): boolean {
  const u = String(url || "").trim();
  return /^https?:\/\//i.test(u) && DIRECT_MEDIA_RE.test(u);
}

export function isExtractableHostUrl(url: string): boolean {
  const u = String(url || "").trim();
  return /^https?:\/\//i.test(u) && HOST_EXTRACTABLE_RE.test(u);
}

function toAbsoluteUrl(base: string, maybeRel: string): string {
  try {
    return new URL(maybeRel, base).toString();
  } catch {
    return maybeRel;
  }
}

async function resolveFirstHopLocation(
  url: string,
  headers: Record<string, string> = {}
): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": CHROME_UA,
        Accept: "*/*",
        ...headers,
      },
      redirect: "manual",
      signal: ctrl.signal,
    });
    const loc = resp.headers.get("location");
    try {
      await resp.body?.cancel();
    } catch {
      // ignore
    }
    if (loc && resp.status >= 300 && resp.status < 400) {
      return toAbsoluteUrl(url, loc);
    }
  } catch {
    // ignore
  } finally {
    clearTimeout(timer);
  }
  return null;
}

export async function pixeldrainExtractor(rawUrl: string): Promise<StreamItem[]> {
  const u = String(rawUrl || "").trim();
  const m =
    u.match(/pixeldrain\.[a-z]+\/(?:u|l|api\/file)\/([A-Za-z0-9_-]+)/i) ||
    u.match(/pixelserver\.[a-z]+\/(?:u|api\/file)\/([A-Za-z0-9_-]+)/i);
  if (!m) {
    return isDirectMediaUrl(u)
      ? [{ server: "Pixeldrain", link: u, type: "mkv" }]
      : [];
  }
  const id = m[1];
  return [
    {
      server: "Pixeldrain Direct",
      link: `https://pixeldrain.com/api/file/${id}?download`,
      type: "mkv",
      headers: { Referer: "https://pixeldrain.com/" },
    },
    {
      server: "Pixeldrain Mirror",
      link: `https://pd.cybar.xyz/${id}`,
      type: "mkv",
    },
  ];
}

export async function gofileExtracter(idOrUrl: string): Promise<StreamItem[]> {
  const raw = String(idOrUrl || "").trim();
  if (!raw) return [];
  const idMatch = raw.match(/gofile\.io\/d\/([A-Za-z0-9_-]+)/i);
  const contentId = idMatch ? idMatch[1] : raw.replace(/^.*\/d\//, "").split(/[/?#]/)[0];
  if (!contentId) return [];

  try {
    const accRes = await fetch("https://api.gofile.io/accounts", {
      method: "POST",
      headers: { "User-Agent": CHROME_UA, Accept: "application/json" },
    });
    const accJson: any = await accRes.json();
    const token = accJson?.data?.token;
    if (!token) return [];

    const contRes = await fetch(
      `https://api.gofile.io/contents/${encodeURIComponent(contentId)}?wt=4fd6sg89d7s6`,
      {
        headers: {
          "User-Agent": CHROME_UA,
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      }
    );
    const contJson: any = await contRes.json();
    const children = contJson?.data?.children || {};
    const streams: StreamItem[] = [];
    for (const child of Object.values<any>(children)) {
      if (child && child.link) {
        streams.push({
          server: `Gofile${child.name ? ` • ${String(child.name).slice(0, 32)}` : ""}`,
          link: String(child.link),
          type: String(child.link).toLowerCase().includes(".mkv") ? "mkv" : "mp4",
          size_bytes: Number(child.size || 0) || undefined,
          headers: {
            Cookie: `accountToken=${token}`,
            Referer: "https://gofile.io/",
          },
        });
      }
    }
    return streams;
  } catch {
    return [];
  }
}

function unpackDeanEdwards(packed: string): string {
  const m = packed.match(
    /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/
  );
  if (!m) return "";
  let p = m[1];
  const a = Number(m[2]);
  let c = Number(m[3]);
  const k = m[4].split("|");
  const baseStr = (num: number): string =>
    (num < a ? "" : baseStr(Math.floor(num / a))) +
    ((num = num % a) > 35 ? String.fromCharCode(num + 29) : num.toString(36));
  while (c--) {
    if (k[c]) {
      p = p.replace(new RegExp(`\\b${baseStr(c)}\\b`, "g"), k[c]);
    }
  }
  return p;
}

export async function superVideoExtractor(dataOrUrl: any): Promise<string> {
  try {
    let html = "";
    if (typeof dataOrUrl === "string") {
      if (/^https?:\/\//i.test(dataOrUrl)) {
        const r = await fetch(dataOrUrl, { headers: { "User-Agent": CHROME_UA } });
        html = await r.text();
      } else {
        html = dataOrUrl;
      }
    } else if (dataOrUrl?.data) {
      html = String(dataOrUrl.data);
    }
    const unpacked = unpackDeanEdwards(html) || html;
    const fileMatch =
      unpacked.match(/file\s*:\s*["'](https?:\/\/[^"']+\.(?:m3u8|mp4)[^"']*)["']/i) ||
      unpacked.match(/(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i) ||
      unpacked.match(/(https?:\/\/[^\s"'<>]+\.mp4[^\s"'<>]*)/i);
    return fileMatch ? fileMatch[1] : "";
  } catch {
    return "";
  }
}

export async function hubcloudExtracter(
  link: string,
  _signal?: AbortSignal,
  helpers?: ExtractorHelpers
): Promise<StreamItem[]> {
  const target = String(link || "").trim();
  if (!/^https?:\/\//i.test(target)) return [];

  const streams: StreamItem[] = [];
  const seen = new Set<string>();
  const addStream = (item: StreamItem) => {
    const clean = String(item.link || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    streams.push({ ...item, link: clean });
  };

  const fetchText = async (url: string, referer?: string): Promise<{ html: string; finalUrl: string }> => {
    const hdrs: Record<string, string> = {
      "User-Agent": CHROME_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      ...(referer ? { Referer: referer } : {}),
    };
    if (helpers?.axios) {
      const res = await helpers.axios.get(url, {
        headers: hdrs,
        responseType: "text",
        timeout: 16000,
      });
      return {
        html: typeof res.data === "string" ? res.data : JSON.stringify(res.data || ""),
        finalUrl: res.request?.responseURL || url,
      };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 16000);
    try {
      const r = await fetch(url, { headers: hdrs, redirect: "follow", signal: ctrl.signal });
      return { html: await r.text(), finalUrl: r.url || url };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    // 1. Check direct first-hop redirect first (IPTVMine-Pro v1.1.2 optimization)
    const firstLoc = await resolveFirstHopLocation(target);
    if (firstLoc && isDirectMediaUrl(firstLoc)) {
      addStream({
        server: "HubCloud Direct",
        link: firstLoc,
        type: firstLoc.toLowerCase().includes(".m3u8") ? "m3u8" : "mkv",
      });
      return streams;
    }

    let currentUrl = target;
    if (currentUrl.includes("drive")) {
      const { html, finalUrl } = await fetchText(currentUrl);
      currentUrl = finalUrl;
      const $ = cheerio.load(html);
      const nextHref =
        $("#download").attr("href") ||
        $('a[href*="gamerxyt"]').attr("href") ||
        $('a[href*="hubcloud"]').attr("href") ||
        $('a[href*="cryptoinsights"]').attr("href") ||
        $('a[href*="carnewz"]').attr("href") ||
        "";
      const scriptUrlMatch = html.match(/var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i);
      const jumpUrl = nextHref || (scriptUrlMatch ? scriptUrlMatch[1] : "");
      if (jumpUrl) currentUrl = toAbsoluteUrl(finalUrl, jumpUrl);
    }

    const { html: pageHtml, finalUrl: pageUrl } = await fetchText(currentUrl, target);
    const $ = cheerio.load(pageHtml);

    // Follow one more interstitial jump if present (e.g. hubcloud -> gamerxyt / hubcloud.php)
    const secondaryJump =
      $("#download").attr("href") ||
      (pageHtml.match(/var\s+url\s*=\s*['"](https?:\/\/[^'"]+)['"]/i)?.[1] ?? "");
    let finalHtml = pageHtml;
    let finalBase = pageUrl;
    if (
      secondaryJump &&
      secondaryJump !== currentUrl &&
      !isDirectMediaUrl(secondaryJump) &&
      /(hubcloud|gamerxyt|vcloud|cryptoinsights|carnewz|dl\.php|hubcloud\.php)/i.test(secondaryJump)
    ) {
      try {
        const nextPage = await fetchText(toAbsoluteUrl(pageUrl, secondaryJump), pageUrl);
        if (nextPage.html && nextPage.html.length > 200) {
          finalHtml = nextPage.html;
          finalBase = nextPage.finalUrl;
        }
      } catch {
        // stay on current page
      }
    }

    const $f = cheerio.load(finalHtml);
    const anchorCandidates: Array<{ label: string; href: string }> = [];
    $f("a[href]").each((_, el) => {
      const href = ($f(el).attr("href") || "").trim();
      const label = $f(el).text().replace(/\s+/g, " ").trim();
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
      anchorCandidates.push({ label, href: toAbsoluteUrl(finalBase, href) });
    });

    // Also inspect raw script/link URLs for Cloudflare R2, FSL, Pixeldrain, Gofile, Buzzheavier
    const rawMediaMatches =
      finalHtml.match(/https?:\/\/[^\s"'<>\\]+(?:\.mkv|\.mp4|\.m3u8|r2\.dev|cloudflarestorage|pixeldrain\.[^/\s"'<>]+|gofile\.io\/d\/[^\s"'<>]+)/gi) ||
      [];
    for (const rawM of rawMediaMatches) {
      anchorCandidates.push({ label: "Direct Mirror", href: rawM });
    }

    for (const cand of anchorCandidates) {
      const lowHref = cand.href.toLowerCase();
      const lowLabel = cand.label.toLowerCase();
      if (
        lowHref.includes("t.me/") ||
        lowHref.includes("telegram") ||
        lowHref.includes("whatsapp") ||
        lowHref.includes("facebook.com") ||
        lowHref.includes("twitter.com") ||
        lowHref.endsWith(".css") ||
        lowHref.endsWith(".js") ||
        lowHref.endsWith(".png") ||
        lowHref.endsWith(".jpg") ||
        lowHref.endsWith(".webp") ||
        lowHref.endsWith(".svg") ||
        lowHref.endsWith(".ico")
      ) {
        continue;
      }

      if (lowHref.includes("pixeldrain.") || lowHref.includes("pixelserver.")) {
        const pd = await pixeldrainExtractor(cand.href);
        pd.forEach(addStream);
        continue;
      }
      if (lowHref.includes("gofile.io/d/")) {
        const gf = await gofileExtracter(cand.href);
        gf.forEach(addStream);
        continue;
      }
      if (
        lowLabel.includes("buzzserver") ||
        lowHref.includes("buzzheavier") ||
        lowHref.includes("/download")
      ) {
        const resolved = await resolveFirstHopLocation(cand.href, { Referer: finalBase });
        if (resolved && /^https?:\/\//i.test(resolved)) {
          addStream({
            server: cand.label || "HubCloud Fast",
            link: resolved,
            type: resolved.toLowerCase().includes(".m3u8") ? "m3u8" : "mkv",
            headers: { Referer: finalBase },
          });
          continue;
        }
      }
      if (
        isDirectMediaUrl(cand.href) ||
        lowHref.includes("r2.dev") ||
        lowHref.includes("cloudflarestorage") ||
        lowHref.includes("fsl") ||
        lowHref.includes("10gbps") ||
        lowHref.includes("hubcdn") ||
        lowHref.includes("pub-") ||
        lowLabel.includes("fsl") ||
        lowLabel.includes("10gbps") ||
        lowLabel.includes("download file") ||
        lowLabel.includes("cloudflare") ||
        lowLabel.includes("zipdisk") ||
        lowLabel.includes("fast server")
      ) {
        const hop = await resolveFirstHopLocation(cand.href, { Referer: finalBase });
        const finalLink = hop && /^https?:\/\//i.test(hop) ? hop : cand.href;
        addStream({
          server: cand.label || "HubCloud Server",
          link: finalLink,
          type: finalLink.toLowerCase().includes(".m3u8")
            ? "m3u8"
            : finalLink.toLowerCase().includes(".mp4")
              ? "mp4"
              : "mkv",
          headers: { Referer: finalBase },
        });
      }
    }
  } catch {
    // return whatever was collected
  }

  return streams;
}

export async function gdFlixExtracter(
  link: string,
  signal?: AbortSignal,
  helpers?: ExtractorHelpers
): Promise<StreamItem[]> {
  const target = String(link || "").trim();
  if (!/^https?:\/\//i.test(target)) return [];
  const streams: StreamItem[] = [];
  const seen = new Set<string>();
  const add = (s: StreamItem) => {
    if (!s.link || seen.has(s.link)) return;
    seen.add(s.link);
    streams.push(s);
  };

  try {
    const res = await fetch(target, {
      headers: { "User-Agent": CHROME_UA, Accept: "text/html,*/*" },
      redirect: "follow",
    });
    const html = await res.text();
    const base = res.url || target;
    const $ = cheerio.load(html);

    const tasks: Promise<void>[] = [];
    $("a[href]").each((_, el) => {
      const href = ($(el).attr("href") || "").trim();
      const label = $(el).text().replace(/\s+/g, " ").trim();
      if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
      const abs = toAbsoluteUrl(base, href);
      const low = abs.toLowerCase();
      if (low.includes("hubcloud") || low.includes("vcloud")) {
        tasks.push(
          hubcloudExtracter(abs, signal, helpers).then((list) => list.forEach(add))
        );
      } else if (low.includes("pixeldrain")) {
        tasks.push(pixeldrainExtractor(abs).then((list) => list.forEach(add)));
      } else if (low.includes("gofile.io/d/")) {
        tasks.push(gofileExtracter(abs).then((list) => list.forEach(add)));
      } else if (
        isDirectMediaUrl(abs) ||
        /instant|fast cloud|direct|resume|r2\.dev/i.test(label)
      ) {
        tasks.push(
          (async () => {
            const loc = await resolveFirstHopLocation(abs, { Referer: base });
            const finalU = loc || abs;
            if (isDirectMediaUrl(finalU) || finalU.includes("r2.dev") || finalU.includes("googleusercontent")) {
              add({
                server: label || "GDFlix Direct",
                link: finalU,
                type: finalU.toLowerCase().includes(".mp4") ? "mp4" : "mkv",
                headers: { Referer: base },
              });
            }
          })()
        );
      }
    });
    await Promise.allSettled(tasks);
  } catch {
    // ignore
  }
  return streams;
}

export async function extractDirectFromHostUrl(
  url: string,
  headers: Record<string, string> = {},
  helpers?: ExtractorHelpers
): Promise<StreamItem[]> {
  const clean = String(url || "").trim();
  if (!/^https?:\/\//i.test(clean)) return [];
  const low = clean.toLowerCase();

  if (isDirectMediaUrl(clean) && !low.includes("pixeldrain") && !low.includes("gofile.io/d/")) {
    return [
      {
        server: "Direct",
        link: clean,
        type: low.includes(".m3u8") ? "m3u8" : low.includes(".mp4") ? "mp4" : "mkv",
        headers,
      },
    ];
  }
  if (low.includes("pixeldrain") || low.includes("pixelserver")) {
    return pixeldrainExtractor(clean);
  }
  if (low.includes("gofile.io/d/")) {
    return gofileExtracter(clean);
  }
  if (
    low.includes("hubcloud") ||
    low.includes("vcloud") ||
    low.includes("hubdrive") ||
    low.includes("gamerxyt") ||
    low.includes("carnewz") ||
    low.includes("cryptoinsights")
  ) {
    return hubcloudExtracter(clean, undefined, helpers);
  }
  if (low.includes("gdflix") || low.includes("gdtot") || low.includes("filepress")) {
    return gdFlixExtracter(clean, undefined, helpers);
  }
  if (low.includes("supervideo")) {
    const u = await superVideoExtractor(clean);
    if (u) {
      return [
        {
          server: "SuperVideo",
          link: u,
          type: u.toLowerCase().includes(".m3u8") ? "m3u8" : "mp4",
          headers: { Referer: clean },
        },
      ];
    }
  }
  return [];
}
