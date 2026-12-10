import fs from "node:fs";
import { CHROME_UA } from "./streamSelector.js";

const ATTR_RE = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
const playlistCache = new Map<string, { channels: any[]; at: number }>();
const PLAYLIST_TTL_MS = 600 * 1000;

export function parseM3uContent(text: string, sourceName = ""): any[] {
  const channels: any[] = [];
  const lines = String(text || "").split(/\r?\n/);
  let currentMeta: Record<string, any> | null = null;
  let pendingHeaders: Record<string, string> = {};

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#EXTINF:")) {
      const attrs: Record<string, string> = {};
      let m: RegExpExecArray | null;
      ATTR_RE.lastIndex = 0;
      while ((m = ATTR_RE.exec(line)) !== null) {
        attrs[m[1]] = m[2];
      }
      const commaIdx = line.lastIndexOf(",");
      const title =
        commaIdx !== -1
          ? line.slice(commaIdx + 1).trim()
          : attrs["tvg-name"] || "Unknown Channel";
      currentMeta = {
        name: title || attrs["tvg-name"] || "Unknown Channel",
        logo: attrs["tvg-logo"] || "",
        group: attrs["group-title"] || "Uncategorized",
        tvg_id: attrs["tvg-id"] || "",
        source: sourceName,
      };
      pendingHeaders = {};
    } else if (line.startsWith("#EXTVLCOPT:")) {
      const opt = line.slice("#EXTVLCOPT:".length).trim();
      const low = opt.toLowerCase();
      if (low.startsWith("http-user-agent=")) {
        pendingHeaders["User-Agent"] = opt.split("=", 2)[1].trim();
      } else if (low.startsWith("http-referrer=") || low.startsWith("http-referer=")) {
        pendingHeaders.Referer = opt.split("=", 2)[1].trim();
      }
    } else if (line.startsWith("#")) {
      continue;
    } else {
      let streamUrl = line;
      const headers = { ...pendingHeaders };
      if (streamUrl.includes("|")) {
        const [base, hdrStr] = streamUrl.split("|", 2);
        streamUrl = base.trim();
        for (const part of (hdrStr || "").split("&")) {
          const eq = part.indexOf("=");
          if (eq > 0) {
            headers[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
          }
        }
      }
      const meta = currentMeta || {
        name: streamUrl.split("/").pop() || "Live Stream",
        logo: "",
        group: "Uncategorized",
        tvg_id: "",
        source: sourceName,
      };
      channels.push({ ...meta, url: streamUrl, headers });
      currentMeta = null;
      pendingHeaders = {};
    }
  }
  return channels;
}

export async function fetchM3uChannels(
  url: string,
  sourceName = "",
  userAgent = "",
  forceRefresh = false
): Promise<any[]> {
  const cached = playlistCache.get(url);
  if (!forceRefresh && cached && Date.now() - cached.at < PLAYLIST_TTL_MS) {
    return cached.channels;
  }

  let text = "";
  if (url.startsWith("file://")) {
    const localPath = url.slice("file://".length);
    text = fs.readFileSync(localPath, "utf-8");
  } else {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 20000);
    try {
      const resp = await fetch(url, {
        headers: { "User-Agent": userAgent || CHROME_UA, Accept: "*/*" },
        redirect: "follow",
        signal: ctrl.signal,
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      text = await resp.text();
    } finally {
      clearTimeout(t);
    }
  }
  const channels = parseM3uContent(text, sourceName);
  playlistCache.set(url, { channels, at: Date.now() });
  return channels;
}

export function clearPlaylistCache(): void {
  playlistCache.clear();
}
