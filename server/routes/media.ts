import { spawn, spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import * as streamGuard from "../auth/streamGuard.js";
import * as remoteZip from "../core/remoteZip.js";
import { CHROME_UA } from "../core/streamSelector.js";
import * as subtitles from "../core/subtitles.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

function sanitizeFilename(rawName: string, fallback = "video"): string {
  const cleaned = String(rawName || "")
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]+/g, "_")
    .replace(/^[ ._]+|[ ._]+$/g, "");
  return cleaned || fallback;
}

function contentDispositionAttachment(
  filename: string,
  fallbackStem = "video"
): string {
  const safeUtf8 = sanitizeFilename(filename, fallbackStem);
  const dot = safeUtf8.lastIndexOf(".");
  const [stem, ext] =
    dot > 0 ? [safeUtf8.slice(0, dot), safeUtf8.slice(dot)] : [safeUtf8, ""];
  const asciiStem =
    stem
      .replace(/[\u2022\u2013\u2014]/g, "-")
      .replace(/[^\x20-\x7e]/g, "")
      .replace(/\s{2,}/g, " ")
      .replace(/^[ ._-]+|[ ._-]+$/g, "") || fallbackStem;
  const asciiExt = ext.replace(/[^\x20-\x7e]/g, "");
  const asciiName = `${asciiStem}${asciiExt}`;
  const encodedUtf8 = encodeURIComponent(safeUtf8);
  return `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedUtf8}`;
}

function resolveMediaTarget(
  tokenArg = "",
  urlArg = "",
  headersArg?: string | Record<string, string> | null
): [string, Record<string, string>, Record<string, string>, boolean] | null {
  let tok = String(tokenArg || "").trim();
  const rawU = String(urlArg || "").trim();
  if (!tok && rawU.startsWith("/api/proxy?")) {
    try {
      const parsed = new URL(rawU, "http://localhost");
      tok = (parsed.searchParams.get("t") || "").trim();
    } catch {
      tok = "";
    }
  }
  if (tok) {
    const unsealed = streamGuard.unsealStream(tok);
    if (!unsealed) return null;
    const [targetUrl, hdrs] = unsealed;
    const reqHeaders = { "User-Agent": CHROME_UA, Accept: "*/*", ...hdrs };
    return [targetUrl, reqHeaders, hdrs, true];
  }
  if (!/^https?:\/\//i.test(rawU)) return null;
  const reqHeaders: Record<string, string> = {
    "User-Agent": CHROME_UA,
    Accept: "*/*",
  };
  const cleanHdrs: Record<string, string> = {};
  let parsedHdrs: any = headersArg;
  if (typeof headersArg === "string" && headersArg.trim()) {
    try {
      parsedHdrs = JSON.parse(headersArg);
    } catch {
      parsedHdrs = null;
    }
  }
  if (parsedHdrs && typeof parsedHdrs === "object") {
    for (const [k, v] of Object.entries(parsedHdrs)) {
      if (k && v) {
        cleanHdrs[String(k)] = String(v);
        reqHeaders[String(k)] = String(v);
      }
    }
  }
  return [rawU, reqHeaders, cleanHdrs, false];
}

function pipeWebBodyToRes(
  upstream: globalThis.Response,
  res: Response,
  byteLimit?: number
): void {
  if (!upstream.body) {
    res.end();
    return;
  }
  const readable = Readable.fromWeb(upstream.body as any);
  let remaining = byteLimit !== undefined ? byteLimit : Infinity;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      readable.destroy();
    } catch {
      // ignore
    }
  };
  res.on("close", cleanup);

  readable.on("data", (chunk: Buffer) => {
    if (closed || res.writableEnded) {
      cleanup();
      return;
    }
    if (remaining <= 0) {
      cleanup();
      res.end();
      return;
    }
    let toWrite = chunk;
    if (chunk.length > remaining) {
      toWrite = chunk.subarray(0, remaining);
      remaining = 0;
    } else if (Number.isFinite(remaining)) {
      remaining -= chunk.length;
    }
    if (!res.write(toWrite)) {
      readable.pause();
      res.once("drain", () => {
        if (!closed) readable.resume();
      });
    }
    if (remaining <= 0) {
      cleanup();
      res.end();
    }
  });
  readable.on("end", () => {
    if (!res.writableEnded) res.end();
  });
  readable.on("error", () => {
    if (!res.writableEnded) res.end();
  });
}

const durationCache = new Map<string, { duration: number; at: number }>();

function buildFfmpegHeaderArgs(reqHeaders: Record<string, string>): string[] {
  const ua = reqHeaders["User-Agent"] || reqHeaders["user-agent"] || CHROME_UA;
  const extraLines: string[] = [];
  for (const [k, v] of Object.entries(reqHeaders)) {
    const kl = k.toLowerCase();
    if (kl === "user-agent" || kl === "range" || kl === "accept-encoding" || !v) {
      continue;
    }
    extraLines.push(`${k}: ${v}`);
  }
  const args = ["-user_agent", ua];
  if (extraLines.length) {
    args.push("-headers", extraLines.join("\r\n") + "\r\n");
  }
  return args;
}

function findBinary(name: string): string | null {
  try {
    const r = spawnSync("which", [name], { encoding: "utf-8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split("\n")[0];
  } catch {
    // ignore
  }
  return null;
}

async function probeMediaDuration(
  url: string,
  reqHeaders: Record<string, string>
): Promise<number> {
  const cached = durationCache.get(url);
  if (cached && Date.now() - cached.at < 30 * 60 * 1000) return cached.duration;
  const ffprobeBin = findBinary("ffprobe");
  if (!ffprobeBin) return 0;
  return new Promise((resolve) => {
    const args = [
      "-v",
      "error",
      ...buildFfmpegHeaderArgs(reqHeaders),
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      url,
    ];
    const proc = spawn(ffprobeBin, args, { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve(0);
    }, 6000);
    proc.stdout.on("data", (d) => {
      out += d.toString("utf-8");
    });
    proc.on("close", () => {
      clearTimeout(timer);
      const sec = Number(out.trim());
      const valid = Number.isFinite(sec) && sec > 0 ? sec : 0;
      if (valid > 0) durationCache.set(url, { duration: valid, at: Date.now() });
      resolve(valid);
    });
    proc.on("error", () => {
      clearTimeout(timer);
      resolve(0);
    });
  });
}

async function handleProxy(req: Request, res: Response): Promise<void> {
  const resolved = resolveMediaTarget(
    String(req.query.t || ""),
    String(req.query.url || ""),
    req.query.headers ? String(req.query.headers) : null
  );
  if (!resolved) {
    res.status(400).json({ error: "Invalid or expired target URL" });
    return;
  }
  const [targetUrl, reqHeaders, rawHdrDict, usedToken] = resolved;
  const doTranscode = req.query.transcode === "1";
  const startSec = Math.max(0, Number(req.query.start || 0) || 0);

  // On-the-fly ffmpeg transcode to browser-universal fragmented MP4 (H.264 + stereo AAC)
  // Fixes MKV / HEVC (H.265) / 10-bit / AC3 / EAC3 / DTS streams in Chrome, Safari, Firefox & Smart TVs
  if (doTranscode && req.method === "GET") {
    const ffmpegBin = findBinary("ffmpeg");
    if (ffmpegBin) {
      const args = [
        "-loglevel",
        "error",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_delay_max",
        "5",
        ...buildFfmpegHeaderArgs(reqHeaders),
        ...(startSec > 0.5 ? ["-ss", startSec.toFixed(2)] : []),
        "-i",
        targetUrl,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-tune",
        "zerolatency",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-b:a",
        "128k",
        "-movflags",
        "frag_keyframe+empty_moov+default_base_moof+faststart",
        "-f",
        "mp4",
        "pipe:1",
      ];
      const proc = spawn(ffmpegBin, args, { stdio: ["ignore", "pipe", "pipe"] });
      let stderrTail = "";
      proc.stderr.on("data", (d) => {
        stderrTail = (stderrTail + d.toString("utf-8")).slice(-500);
      });
      res.setHeader("Content-Type", "video/mp4");
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      res.status(200);
      proc.stdout.pipe(res);
      const killProc = () => {
        try {
          if (!proc.killed) proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      };
      req.on("close", killProc);
      res.on("close", killProc);
      proc.on("error", () => {
        if (!res.headersSent) {
          res.status(502).json({ error: "Transcoder failed to start" });
        } else if (!res.writableEnded) {
          res.end();
        }
      });
      proc.on("close", (code) => {
        if (code && code !== 0 && !res.headersSent) {
          res.status(502).json({ error: `Transcode failed: ${stderrTail}` });
        }
      });
      return;
    }
  }

  if (req.headers.range) {
    reqHeaders.Range = String(req.headers.range);
  }
  if (!reqHeaders["Accept-Encoding"] && !reqHeaders["accept-encoding"]) {
    reqHeaders["Accept-Encoding"] = "identity";
  }

  let upstream: globalThis.Response;
  const ctrl = new AbortController();
  const connectTimer = setTimeout(() => ctrl.abort(), 30000);
  req.on("close", () => {
    if (!res.writableEnded) ctrl.abort();
  });
  try {
    upstream = await fetch(targetUrl, {
      method: req.method === "HEAD" ? "HEAD" : "GET",
      headers: reqHeaders,
      redirect: "follow",
      signal: ctrl.signal,
    });
    clearTimeout(connectTimer);
  } catch (err: any) {
    clearTimeout(connectTimer);
    res
      .status(502)
      .json({ error: `Upstream fetch failed: ${err?.message || err}` });
    return;
  }

  const ct = upstream.headers.get("content-type") || "application/octet-stream";
  const finalLowUrl = (upstream.url || targetUrl).toLowerCase().split("?")[0];
  const isHls =
    ct.toLowerCase().includes("mpegurl") ||
    targetUrl.toLowerCase().split("?")[0].endsWith(".m3u8") ||
    finalLowUrl.endsWith(".m3u8");

  const excluded = new Set([
    "transfer-encoding",
    "connection",
    "content-encoding",
    "content-disposition",
  ]);

  if (req.method === "HEAD") {
    upstream.headers.forEach((v, k) => {
      if (!excluded.has(k.toLowerCase())) res.setHeader(k, v);
    });
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.status(upstream.status).end();
    return;
  }

  if (isHls && upstream.ok) {
    const text = await upstream.text();
    const baseUrl = upstream.url || targetUrl;
    const rawHdrs = req.query.headers ? String(req.query.headers) : "";
    const hdrParam = rawHdrs ? `&headers=${encodeURIComponent(rawHdrs)}` : "";

    const rewriteRef = (absU: string) => {
      if (usedToken) {
        const segTok = encodeURIComponent(
          streamGuard.sealStream(absU, rawHdrDict)
        );
        return `/api/proxy?t=${segTok}`;
      }
      return `/api/proxy?url=${encodeURIComponent(absU)}${hdrParam}`;
    };

    const rewritten = text.split(/\r?\n/).map((line) => {
      const stripped = line.trim();
      if (stripped && !stripped.startsWith("#")) {
        try {
          return rewriteRef(new URL(stripped, baseUrl).toString());
        } catch {
          return line;
        }
      }
      if (stripped.startsWith("#") && stripped.includes('URI="')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri) => {
          try {
            return `URI="${rewriteRef(new URL(uri, baseUrl).toString())}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }
      return line;
    });

    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.status(200).send(rewritten.join("\n"));
    return;
  }

  if (upstream.headers.get("content-encoding")) {
    excluded.add("content-length");
  }
  upstream.headers.forEach((v, k) => {
    if (!excluded.has(k.toLowerCase())) res.setHeader(k, v);
  });
  res.setHeader("Access-Control-Allow-Origin", "*");
  const curCt = String(res.getHeader("content-type") || "").toLowerCase();
  if (
    curCt.includes("video/mkv") ||
    curCt.includes("matroska") ||
    ((!curCt || curCt.includes("octet-stream")) && finalLowUrl.endsWith(".mkv"))
  ) {
    // Chromium's Matroska demuxer plays MKV natively when served as video/webm (rejects video/mkv & octet-stream)
    res.setHeader("Content-Type", "video/webm");
  } else if (!curCt || curCt.includes("octet-stream")) {
    if (finalLowUrl.endsWith(".mp4") || finalLowUrl.endsWith(".m4v")) {
      res.setHeader("Content-Type", "video/mp4");
    } else if (finalLowUrl.endsWith(".webm")) {
      res.setHeader("Content-Type", "video/webm");
    }
  }
  if (!res.getHeader("accept-ranges")) {
    res.setHeader("Accept-Ranges", "bytes");
  }

  res.status(upstream.status);
  pipeWebBodyToRes(upstream, res);
}

router.get("/api/proxy", handleProxy);
router.head("/api/proxy", handleProxy);

router.get("/api/probe-duration", async (req: Request, res: Response) => {
  const resolved = resolveMediaTarget(
    String(req.query.t || ""),
    String(req.query.url || ""),
    req.query.headers ? String(req.query.headers) : null
  );
  if (!resolved) {
    res.json({ duration: 0 });
    return;
  }
  const [targetUrl, reqHeaders] = resolved;
  const duration = await probeMediaDuration(targetUrl, reqHeaders);
  res.json({ duration });
});

router.post(
  "/api/subtitles/convert",
  upload.single("file"),
  async (req: Request, res: Response) => {
    let offsetMs = 0;
    let rawText = "";
    if (req.file) {
      offsetMs = Number(req.body?.offset_ms || 0) || 0;
      rawText = req.file.buffer.toString("utf-8").replace(/^\uFEFF/, "");
    } else {
      const data = req.body && typeof req.body === "object" ? req.body : {};
      offsetMs = Number(data.offset_ms || 0) || 0;
      if (data.text) {
        rawText = String(data.text);
      } else if (data.url) {
        try {
          rawText = await subtitles.fetchRemoteSubtitle(String(data.url));
        } catch (err: any) {
          res.status(502).json({
            error: `Failed to fetch subtitle URL: ${err?.message || err}`,
          });
          return;
        }
      } else {
        res
          .status(400)
          .json({ error: "Provide a subtitle file, url, or text" });
        return;
      }
    }
    const vtt = subtitles.convertToWebVtt(rawText, offsetMs);
    res.setHeader("Content-Type", "text/vtt; charset=utf-8");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.status(200).send(vtt);
  }
);

router.get("/api/download", async (req: Request, res: Response) => {
  const resolved = resolveMediaTarget(
    String(req.query.t || ""),
    String(req.query.url || ""),
    req.query.headers ? String(req.query.headers) : null
  );
  if (!resolved) {
    res.status(400).json({ error: "Invalid or expired download link" });
    return;
  }
  const [targetUrl, reqHeaders] = resolved;
  const safeBase = sanitizeFilename(String(req.query.filename || "video"), "video");
  if (req.headers.range) reqHeaders.Range = String(req.headers.range);
  reqHeaders["Accept-Encoding"] = "identity";

  let upstream: globalThis.Response;
  try {
    upstream = await fetch(targetUrl, {
      headers: reqHeaders,
      redirect: "follow",
    });
  } catch (err: any) {
    res.status(502).json({ error: `Download failed: ${err?.message || err}` });
    return;
  }

  if (!upstream.ok && upstream.status !== 206) {
    res.status(502).json({ error: `Upstream returned HTTP ${upstream.status}` });
    return;
  }

  const ct = (upstream.headers.get("content-type") || "application/octet-stream").toLowerCase();
  const finalLow = (upstream.url || targetUrl).toLowerCase().split("?")[0];
  const upCd = (upstream.headers.get("content-disposition") || "").toLowerCase();
  let ext = "";
  for (const cand of [".mp4", ".mkv", ".webm", ".m4v", ".ts", ".avi", ".m3u8", ".zip"]) {
    if (finalLow.endsWith(cand) || upCd.includes(cand)) {
      ext = cand;
      break;
    }
  }
  if (!ext) {
    if (ct.includes("matroska")) ext = ".mkv";
    else if (ct.includes("webm")) ext = ".webm";
    else if (ct.includes("mpegurl")) ext = ".m3u8";
    else if (ct.includes("zip")) ext = ".zip";
    else ext = ".mp4";
  }
  const filename = safeBase.toLowerCase().endsWith(ext)
    ? safeBase
    : `${safeBase}${ext}`;

  res.setHeader(
    "Content-Type",
    upstream.headers.get("content-type") || "application/octet-stream"
  );
  res.setHeader("Content-Disposition", contentDispositionAttachment(filename, "video"));
  res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || "bytes");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (upstream.headers.get("content-length") && !upstream.headers.get("content-encoding")) {
    res.setHeader("Content-Length", upstream.headers.get("content-length")!);
  }
  if (upstream.headers.get("content-range")) {
    res.setHeader("Content-Range", upstream.headers.get("content-range")!);
  }
  res.status(upstream.status);
  pipeWebBodyToRes(upstream, res);
});

router.all("/api/zip/inspect", async (req: Request, res: Response) => {
  const isPost = req.method === "POST";
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const tokArg = isPost
    ? String(body.token || body.t || "").trim()
    : String(req.query.t || "").trim();
  const urlArg = isPost
    ? String(body.url || "").trim()
    : String(req.query.url || "").trim();
  const hdrsArg = isPost ? body.headers || {} : {};

  const resolved = resolveMediaTarget(tokArg, urlArg, hdrsArg);
  if (!resolved) {
    res.status(400).json({ error: "Invalid ZIP URL" });
    return;
  }
  const [url, , headers] = resolved;
  try {
    const entries = await remoteZip.listRemoteZipVideos(url, headers);
    const encT = encodeURIComponent(streamGuard.sealStream(url, headers));
    const out = entries.map((e) => {
      const encE = encodeURIComponent(e.entry);
      return {
        ...e,
        stream_url: `/api/zip/stream?t=${encT}&entry=${encE}`,
        download_url: `/api/zip/stream?t=${encT}&entry=${encE}&download=1`,
      };
    });
    res.json({ entries: out, count: out.length });
  } catch (err: any) {
    res.status(502).json({ entries: [], error: err?.message || String(err) });
  }
});

function findFfmpegBinary(): string | null {
  try {
    const r = spawnSync("which", ["ffmpeg"], { encoding: "utf-8" });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split("\n")[0];
  } catch {
    // ignore
  }
  return null;
}

async function handleZipStream(req: Request, res: Response): Promise<void> {
  const entryName = String(req.query.entry || "").trim();
  const asDownload = req.query.download === "1";
  const doTranscode = req.query.transcode === "1";
  const startSec = Math.max(0, Number(req.query.start || 0) || 0);
  const resolved = resolveMediaTarget(
    String(req.query.t || ""),
    String(req.query.url || ""),
    req.query.headers ? String(req.query.headers) : null
  );
  if (!resolved || !entryName) {
    res.status(400).json({ error: "Valid token/url and entry are required" });
    return;
  }
  const [url, , rawHdrs] = resolved;
  const hdrs: Record<string, string> = {
    "User-Agent": CHROME_UA,
    Accept: "*/*",
    ...rawHdrs,
  };

  let entries: remoteZip.ZipVideoEntry[];
  try {
    entries = await remoteZip.listRemoteZipVideos(url, hdrs);
  } catch (err: any) {
    res.status(502).json({ error: `Failed to read remote ZIP: ${err?.message || err}` });
    return;
  }

  const target = entries.find((e) => e.entry === entryName);
  if (!target) {
    res.status(404).json({ error: "Episode not found inside remote ZIP" });
    return;
  }

  const fileSize = target.size;
  const mime = remoteZip.guessVideoMime(target.filename);
  const safeFname = sanitizeFilename(target.filename, "episode.mkv");

  res.setHeader("Content-Type", mime);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (asDownload) {
    res.setHeader(
      "Content-Disposition",
      contentDispositionAttachment(safeFname, "episode")
    );
  }

  if (req.method === "HEAD") {
    res.setHeader("Content-Length", String(fileSize));
    res.status(200).end();
    return;
  }

  if (doTranscode && !asDownload && target.stored && target.data_offset >= 0) {
    const ffmpegBin = findFfmpegBinary();
    if (ffmpegBin) {
      const upstream = await fetch(url, {
        headers: {
          ...hdrs,
          Range: `bytes=${target.data_offset}-${target.data_offset + fileSize - 1}`,
        },
        redirect: "follow",
      });
      if (upstream.body) {
        const args = [
          "-loglevel",
          "error",
          "-i",
          "pipe:0",
          ...(startSec > 0.5 ? ["-ss", startSec.toFixed(2)] : []),
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-crf",
          "24",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-ac",
          "2",
          "-b:a",
          "128k",
          "-movflags",
          "frag_keyframe+empty_moov+faststart",
          "-f",
          "mp4",
          "pipe:1",
        ];
        const proc = spawn(ffmpegBin, args, { stdio: ["pipe", "pipe", "ignore"] });
        res.setHeader("Content-Type", "video/mp4");
        res.status(200);
        const inputStream = Readable.fromWeb(upstream.body as any);
        inputStream.pipe(proc.stdin);
        proc.stdout.pipe(res);
        res.on("close", () => {
          try {
            inputStream.destroy();
            proc.kill("SIGKILL");
          } catch {
            // ignore
          }
        });
        return;
      }
    }
  }

  if (target.stored && target.data_offset >= 0) {
    const rangeHdr = String(req.headers.range || "");
    let start = 0;
    let end = fileSize - 1;
    let statusCode = 200;
    if (rangeHdr.startsWith("bytes=")) {
      const m = rangeHdr.match(/bytes=(\d*)-(\d*)/);
      if (m) {
        const [, sStr, eStr] = m;
        if (sStr) {
          start = Number(sStr);
          end = eStr ? Number(eStr) : fileSize - 1;
        } else if (eStr) {
          start = Math.max(0, fileSize - Number(eStr));
          end = fileSize - 1;
        }
        start = Math.max(0, Math.min(start, fileSize - 1));
        end = Math.max(start, Math.min(end, fileSize - 1));
        statusCode = 206;
      }
    }
    const length = end - start + 1;
    const upstream = await fetch(url, {
      headers: {
        ...hdrs,
        Range: `bytes=${target.data_offset + start}-${target.data_offset + end}`,
      },
      redirect: "follow",
    });
    res.setHeader("Content-Length", String(length));
    if (statusCode === 206) {
      res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
    }
    res.status(statusCode);
    pipeWebBodyToRes(upstream, res, length);
    return;
  }

  // ZIP_DEFLATED fallback using raw inflate stream over the compressed byte range
  if (target.data_offset >= 0 && target.compressed_size > 0) {
    const upstream = await fetch(url, {
      headers: {
        ...hdrs,
        Range: `bytes=${target.data_offset}-${target.data_offset + target.compressed_size - 1}`,
      },
      redirect: "follow",
    });
    if (upstream.body) {
      res.status(200);
      const rawStream = Readable.fromWeb(upstream.body as any);
      const inflater = zlib.createInflateRaw();
      rawStream.pipe(inflater).pipe(res);
      res.on("close", () => {
        try {
          rawStream.destroy();
          inflater.destroy();
        } catch {
          // ignore
        }
      });
      return;
    }
  }

  res.status(502).json({ error: "Unsupported ZIP entry compression or offset" });
}

router.get("/api/zip/stream", handleZipStream);
router.head("/api/zip/stream", handleZipStream);

export default router;
