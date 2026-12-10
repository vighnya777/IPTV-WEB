export const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const DEAD_MARKERS = [
  "<!doctype html",
  "<html",
  "daily_limit_exceeded",
  "daily limit",
  "limit exceeded",
  "download limit",
  "too many requests",
  "rate limit",
  "quota exceeded",
  "bandwidth limit",
  "stream expired",
  "link expired",
  "file not found",
  "google drive - virus scan warning",
];

const ARCHIVE_EXTS = [".rar", ".7z", ".tar", ".gz", ".torrent", ".apk", ".exe"];
const DOWNLOAD_ONLY_HINTS = [
  "download only",
  "download-only",
  "gdrive (download",
  "gdflix",
  "gdtot",
];
const FAST_CDN_HINTS = [
  "r2.dev",
  "cloudflarestorage",
  "hubcloud",
  "fsl",
  "pixelserver",
  "pixeldrain",
  "gofile",
  "fastdl",
  "10gbps",
  "workers.dev",
];

export interface StreamItem {
  server?: string;
  link: string;
  type?: string;
  quality?: string;
  headers?: Record<string, string>;
  size_bytes?: number;
  size?: number | string;
  size_hint?: string;
  is_zip_pack?: boolean;
  is_hls?: boolean;
  token?: string;
  alreadyProxied?: boolean;
  is_mkv?: boolean;
  needs_transcode?: boolean;
  codec_hint?: string;
  is_transcode?: boolean;
  subtitles?: any[];
  [key: string]: any;
}

export type ProbeTier = "FAST_LIVE" | "ZIP_PACK" | "RECOVERABLE" | "DEAD";

export function classifyProbe(
  statusCode: number,
  contentType: string,
  headBytes: Buffer,
  url = ""
): [ProbeTier, number] {
  const ct = (contentType || "").toLowerCase();
  const urlClean = (url || "").toLowerCase().split("?")[0];
  if (ARCHIVE_EXTS.some((ext) => urlClean.endsWith(ext))) {
    return ["DEAD", 9];
  }
  if (
    ct.includes("application/x-rar") ||
    ct.includes("application/pdf") ||
    ct.includes("image/")
  ) {
    return ["DEAD", 9];
  }

  const headLower = headBytes.toString("latin1").trimStart().toLowerCase();
  if (statusCode >= 200 && statusCode <= 299) {
    const isHtml =
      (ct.startsWith("text/html") || ct.includes("xhtml")) &&
      (headLower.startsWith("<!doctype html") ||
        headLower.startsWith("<html") ||
        headLower.includes("<head") ||
        headLower.includes("<body"));
    const isDeadText = DEAD_MARKERS.some((m) => headLower.includes(m));
    const isErrorJson =
      ct.includes("json") &&
      ["limit", "expired", "error", "not found"].some((k) =>
        headLower.includes(k)
      );
    if (isHtml || isDeadText || isErrorJson) {
      return ["DEAD", 9];
    }

    const isZipMagic =
      headBytes.length >= 4 &&
      headBytes[0] === 0x50 &&
      headBytes[1] === 0x4b &&
      headBytes[2] === 0x03 &&
      headBytes[3] === 0x04;
    if (
      isZipMagic ||
      ct.includes("application/zip") ||
      ct.includes("application/x-zip") ||
      (url || "").toLowerCase().includes(".zip")
    ) {
      return ["ZIP_PACK", 2];
    }

    const isEbmlMkv =
      headBytes.length >= 4 &&
      headBytes[0] === 0x1a &&
      headBytes[1] === 0x45 &&
      headBytes[2] === 0xdf &&
      headBytes[3] === 0xa3;
    if (
      ct.includes("mpegurl") ||
      urlClean.endsWith(".m3u8") ||
      headLower.startsWith("#extm3u")
    ) {
      return ["FAST_LIVE", 0];
    }
    if (
      ct.includes("video/mp4") ||
      ct.includes("video/webm") ||
      urlClean.endsWith(".mp4") ||
      urlClean.endsWith(".m4v") ||
      urlClean.endsWith(".webm")
    ) {
      return ["FAST_LIVE", 0];
    }
    if (
      ct.includes("matroska") ||
      ct.includes("x-msvideo") ||
      urlClean.endsWith(".mkv") ||
      urlClean.endsWith(".avi") ||
      urlClean.endsWith(".flv") ||
      isEbmlMkv
    ) {
      return ["FAST_LIVE", 2];
    }
    return ["FAST_LIVE", 1];
  }
  // Explicit JSON/HTML error responses on 401/403 (e.g. Pixeldrain hotlink captcha block) are dead, not playable
  if (statusCode === 401 || statusCode === 403) {
    if (
      ct.includes("json") ||
      ct.includes("text/html") ||
      headLower.includes("captcha_required") ||
      headLower.includes("hotlinking_not_allowed") ||
      headLower.includes("file_rate_limited") ||
      headLower.includes("access denied")
    ) {
      return ["DEAD", 9];
    }
    return ["RECOVERABLE", 2];
  }
  // Treat method/range-gated or transient 429/503 CDNs as RECOVERABLE so working streams aren't dropped
  if (
    statusCode === 405 ||
    statusCode === 416 ||
    statusCode === 429 ||
    statusCode === 503
  ) {
    return ["RECOVERABLE", 2];
  }
  return ["DEAD", 9];
}

function extractTotalSize(
  status: number,
  headers: Headers,
  ct: string,
  url: string
): number | null {
  if (
    ct.toLowerCase().includes("mpegurl") ||
    url.toLowerCase().split("?")[0].endsWith(".m3u8")
  ) {
    return null;
  }
  const cr = headers.get("content-range") || "";
  if (cr.includes("/")) {
    const total = cr.split("/").pop()?.trim() || "";
    if (/^\d+$/.test(total) && Number(total) > 0) return Number(total);
  }
  if (status === 200) {
    const cl = (headers.get("content-length") || "").trim();
    if (/^\d+$/.test(cl) && Number(cl) > 0) return Number(cl);
  }
  return null;
}

async function headContentLength(
  url: string,
  hdrs: Record<string, string>,
  timeoutMs: number
): Promise<number | null> {
  const headHdrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(hdrs)) {
    if (k.toLowerCase() !== "range") headHdrs[k] = v;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: "HEAD",
      headers: headHdrs,
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (resp.ok) {
      return extractTotalSize(
        resp.status,
        resp.headers,
        resp.headers.get("content-type") || "",
        resp.url || url
      );
    }
  } catch {
    // ignore
  } finally {
    clearTimeout(timer);
  }
  return null;
}

async function readHeadChunk(resp: Response, maxBytes = 1024): Promise<Buffer> {
  if (!resp.body) return Buffer.alloc(0);
  const reader = resp.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(Buffer.from(value));
      total += value.byteLength;
    }
  } catch {
    // ignore abort
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
  return Buffer.concat(chunks).subarray(0, maxBytes);
}

function splitPipedUrl(rawUrl: string): [string, Record<string, string>] {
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

interface ProbeOutcome {
  idx: number;
  stream: StreamItem;
  tier: ProbeTier;
  compat: number;
  latency: number;
  sizeBytes: number | null;
  isMkv: boolean;
  needsTranscode: boolean;
  codecHint: string;
}

function detectMkvCodecInfo(
  headBytes: Buffer,
  contentType: string,
  url: string,
  stream: StreamItem
): { isMkv: boolean; needsTranscode: boolean; codecHint: string } {
  const ct = (contentType || "").toLowerCase();
  const urlClean = (url || "").toLowerCase().split("?")[0];
  const isEbml =
    headBytes.length >= 4 &&
    headBytes[0] === 0x1a &&
    headBytes[1] === 0x45 &&
    headBytes[2] === 0xdf &&
    headBytes[3] === 0xa3;
  const isMkv =
    isEbml ||
    ct.includes("matroska") ||
    ct.includes("video/mkv") ||
    urlClean.endsWith(".mkv") ||
    String(stream.type || "").toLowerCase() === "mkv";

  if (!isMkv) {
    // Also check MP4/label for HEVC/10bit/AC3/EAC3
    const ascii = headBytes.toString("latin1");
    const label = `${stream.server || ""} ${stream.quality || ""} ${url}`.toLowerCase();
    const isHevc =
      ascii.includes("hvc1") ||
      ascii.includes("hev1") ||
      /\b(hevc|x265|h265|10bit|10-bit)\b/i.test(label);
    const isDolbyAudio =
      ascii.includes("ac-3") ||
      ascii.includes("ec-3") ||
      /\b(ac3|eac3|ddp?5\.1|dts|truehd|atmos)\b/i.test(label);
    return {
      isMkv: false,
      needsTranscode: isHevc || isDolbyAudio,
      codecHint: isHevc ? "HEVC" : isDolbyAudio ? "Dolby/DTS" : "",
    };
  }

  const ascii = headBytes.toString("latin1");
  const hasHevc = ascii.includes("V_MPEGH/ISO/HEVC");
  const hasBadAudio =
    ascii.includes("A_AC3") ||
    ascii.includes("A_EAC3") ||
    ascii.includes("A_DTS") ||
    ascii.includes("A_TRUEHD") ||
    ascii.includes("A_MLP");
  const label = `${stream.server || ""} ${stream.quality || ""} ${url}`.toLowerCase();
  const labelHintsTranscode = /\b(hevc|x265|h265|10bit|10-bit|ac3|eac3|ddp?5\.1|dts|truehd|atmos)\b/i.test(
    label
  );
  const needsTranscode = hasHevc || hasBadAudio || labelHintsTranscode;
  const parts: string[] = [];
  if (hasHevc) parts.push("HEVC");
  if (hasBadAudio) parts.push("Dolby/DTS");
  return {
    isMkv: true,
    needsTranscode,
    codecHint: parts.join("+") || "MKV",
  };
}

async function probeOne(
  idx: number,
  stream: StreamItem,
  timeoutMs = 3500
): Promise<ProbeOutcome> {
  const [url, pipedHdrs] = splitPipedUrl(stream.link || "");
  if (!/^https?:\/\//i.test(url)) {
    return {
      idx,
      stream,
      tier: /^rtmps?:\/\//i.test(url) ? "FAST_LIVE" : "DEAD",
      compat: 2,
      latency: 0,
      sizeBytes: null,
      isMkv: false,
      needsTranscode: false,
      codecHint: "",
    };
  }

  const urlPath = url.toLowerCase().split("?")[0].split("#")[0];
  const isPlaylist = urlPath.endsWith(".m3u8") || urlPath.endsWith(".m3u");
  const hdrs: Record<string, string> = {
    "User-Agent": CHROME_UA,
    Accept: "*/*",
  };
  if (!isPlaylist) hdrs.Range = "bytes=0-65535";
  for (const [k, v] of Object.entries({ ...pipedHdrs, ...(stream.headers || {}) })) {
    if (String(k).trim() && String(v).trim()) {
      hdrs[String(k).trim()] = String(v).trim();
    }
  }

  const start = Date.now();
  const attemptFetch = async (useRange: boolean): Promise<ProbeOutcome | null> => {
    const reqHdrs = { ...hdrs };
    if (!useRange) delete reqHdrs.Range;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        method: "GET",
        headers: reqHdrs,
        redirect: "follow",
        signal: ctrl.signal,
      });
      const elapsed = Date.now() - start;
      // Retry without Range if CDN rejects range requests (405/416/403)
      if (useRange && (resp.status === 405 || resp.status === 416 || resp.status === 403)) {
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
        return null;
      }
      const ct = resp.headers.get("content-type") || "";
      const shouldReadHead =
        resp.ok ||
        ((resp.status === 401 || resp.status === 403) &&
          (ct.toLowerCase().includes("json") || ct.toLowerCase().includes("text/")));
      const head = shouldReadHead
        ? await readHeadChunk(resp, isPlaylist ? 16384 : 65536)
        : Buffer.alloc(0);
      if (!shouldReadHead) {
        try {
          await resp.body?.cancel();
        } catch {
          // ignore
        }
      }
      const finalUrl = resp.url || url;
      const [tier, compat] = classifyProbe(resp.status, ct, head, finalUrl);
      const codecInfo =
        tier === "FAST_LIVE"
          ? detectMkvCodecInfo(head, ct, finalUrl, stream)
          : { isMkv: false, needsTranscode: false, codecHint: "" };
      let sizeBytes =
        tier !== "DEAD" && resp.ok
          ? extractTotalSize(resp.status, resp.headers, ct, finalUrl)
          : null;
      if (
        tier !== "DEAD" &&
        sizeBytes === null &&
        !(
          ct.toLowerCase().includes("mpegurl") ||
          finalUrl.toLowerCase().split("?")[0].endsWith(".m3u8")
        )
      ) {
        sizeBytes = await headContentLength(url, reqHdrs, Math.min(timeoutMs, 2200));
      }
      return {
        idx,
        stream,
        tier,
        compat,
        latency: elapsed,
        sizeBytes,
        isMkv: codecInfo.isMkv,
        needsTranscode: codecInfo.needsTranscode,
        codecHint: codecInfo.codecHint,
      };
    } catch (err: any) {
      const msg = String(err?.message || err || "").toLowerCase();
      if (msg.includes("enotfound") || msg.includes("invalid url")) {
        return {
          idx,
          stream,
          tier: "DEAD",
          compat: 9,
          latency: 99999,
          sizeBytes: null,
          isMkv: false,
          needsTranscode: false,
          codecHint: "",
        };
      }
      return {
        idx,
        stream,
        tier: "RECOVERABLE",
        compat: 2,
        latency: 99999,
        sizeBytes: null,
        isMkv: false,
        needsTranscode: false,
        codecHint: "",
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const first = await attemptFetch(!isPlaylist);
  if (first) return first;
  const second = await attemptFetch(false);
  return (
    second || {
      idx,
      stream,
      tier: "RECOVERABLE",
      compat: 2,
      latency: 99999,
      sizeBytes: null,
      isMkv: false,
      needsTranscode: false,
      codecHint: "",
    }
  );
}

export async function enrichStreamSizes(
  streams: StreamItem[],
  timeoutMs = 2200
): Promise<StreamItem[]> {
  if (!streams?.length) return streams || [];
  const out = streams.map((s) => ({ ...s }));
  await Promise.all(
    out.map(async (item) => {
      if (item.size_bytes) return;
      const u = String(item.link || "").trim();
      if (!/^https?:\/\//i.test(u) || u.toLowerCase().includes(".m3u8")) return;
      const hdrs: Record<string, string> = {
        "User-Agent": CHROME_UA,
        Accept: "*/*",
        ...(item.headers || {}),
      };
      const sz = await headContentLength(u, hdrs, timeoutMs);
      if (sz) item.size_bytes = sz;
    })
  );
  return out;
}

export async function filterAndRankPlayable(
  streams: StreamItem[],
  preferH264 = true,
  timeoutMs = 3500
): Promise<StreamItem[]> {
  if (!streams?.length) return [];
  const head = streams.slice(0, 16);
  const tail = streams.slice(16);

  const results = await Promise.all(
    head.map((s, idx) => probeOne(idx, s, timeoutMs))
  );

  const tierRank: Record<ProbeTier, number> = {
    FAST_LIVE: 0,
    ZIP_PACK: 1,
    RECOVERABLE: 2,
    DEAD: 3,
  };

  const downloadOnlyPenalty = (s: StreamItem): number => {
    const label = `${s.server || ""} ${s.quality || ""}`.toLowerCase();
    if (DOWNLOAD_ONLY_HINTS.some((h) => label.includes(h))) return 2;
    if (
      label.includes("gdrive") ||
      String(s.link || "").toLowerCase().includes("drive.google.com")
    ) {
      return 1;
    }
    return 0;
  };

  const fastCdnBonus = (s: StreamItem): number => {
    const combined = `${s.server || ""} ${s.link || ""}`.toLowerCase();
    return FAST_CDN_HINTS.some((h) => combined.includes(h)) ? 0 : 1;
  };

  const codecPenalty = (s: StreamItem): number => {
    if (!preferH264) return 0;
    const label = `${s.server || ""} ${s.quality || ""} ${s.link || ""}`.toLowerCase();
    return /(10bit|10-bit|hevc|x265|h265)/i.test(label) ? 1 : 0;
  };

  const playable = results.filter((r) => r.tier !== "DEAD");
  playable.sort((a, b) => {
    // Verified FAST_LIVE / ZIP_PACK streams ALWAYS rank above unverified RECOVERABLE streams
    const d1 = tierRank[a.tier] - tierRank[b.tier];
    if (d1 !== 0) return d1;
    const d2 = downloadOnlyPenalty(a.stream) - downloadOnlyPenalty(b.stream);
    if (d2 !== 0) return d2;
    const d3 = a.compat - b.compat;
    if (d3 !== 0) return d3;
    const d4 = fastCdnBonus(a.stream) - fastCdnBonus(b.stream);
    if (d4 !== 0) return d4;
    const d5 = codecPenalty(a.stream) - codecPenalty(b.stream);
    if (d5 !== 0) return d5;
    return a.latency + a.idx * 60 - (b.latency + b.idx * 60);
  });

  const out: StreamItem[] = playable.map((r) => {
    const item: StreamItem = { ...r.stream };
    if (r.tier === "ZIP_PACK") item.is_zip_pack = true;
    if (r.sizeBytes && !item.size_bytes) item.size_bytes = r.sizeBytes;
    if (r.isMkv) item.is_mkv = true;
    if (r.needsTranscode) item.needs_transcode = true;
    if (r.codecHint) item.codec_hint = r.codecHint;
    return item;
  });
  return [...out, ...tail];
}
