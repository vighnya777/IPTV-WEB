import path from "node:path";
import { CHROME_UA } from "./streamSelector.js";

const VIDEO_EXTS = [".mp4", ".mkv", ".webm", ".m4v", ".mov", ".avi", ".ts"];
const zipIndexCache = new Map<string, { entries: ZipVideoEntry[]; at: number }>();
const ZIP_CACHE_TTL_MS = 1800 * 1000;

export interface ZipVideoEntry {
  entry: string;
  filename: string;
  title: string;
  size: number;
  compress_type: number;
  stored: boolean;
  data_offset: number;
  compressed_size: number;
}

function naturalCompare(a: string, b: string): number {
  const ta = a.split(/(\d+)/);
  const tb = b.split(/(\d+)/);
  const len = Math.max(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const pa = ta[i] || "";
    const pb = tb[i] || "";
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa) ? Number(pa) : NaN;
    const nb = /^\d+$/.test(pb) ? Number(pb) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return pa.toLowerCase().localeCompare(pb.toLowerCase());
  }
  return 0;
}

function prettyEpisodeTitle(filename: string, idx: number): string {
  const base = path.posix.basename(filename || "");
  const m = base.match(/S0*(\d+)[ ._-]*E0*(\d+)/i);
  if (m) {
    return `Episode ${Number(m[2])} • S${String(Number(m[1])).padStart(2, "0")}E${String(Number(m[2])).padStart(2, "0")}`;
  }
  const m2 = base.match(/(?:ep|episode)[ ._-]*0*(\d+)/i);
  if (m2) return `Episode ${Number(m2[1])}`;
  const clean = base.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/\./g, " ").trim();
  return clean || `Episode ${idx + 1}`;
}

async function fetchRange(
  url: string,
  start: number,
  end: number,
  headers: Record<string, string>
): Promise<{ buf: Buffer; totalSize: number | null }> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const resp = await fetch(url, {
      headers: {
        "User-Agent": CHROME_UA,
        Accept: "*/*",
        ...headers,
        Range: `bytes=${start}-${end}`,
      },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!resp.ok && resp.status !== 206) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const cr = resp.headers.get("content-range") || "";
    const m = cr.match(/\/(\d+)$/);
    const cl = resp.headers.get("content-length") || "";
    const totalSize = m
      ? Number(m[1])
      : resp.status === 200 && /^\d+$/.test(cl)
        ? Number(cl)
        : null;
    const buf = Buffer.from(await resp.arrayBuffer());
    return { buf, totalSize };
  } finally {
    clearTimeout(t);
  }
}

export async function listRemoteZipVideos(
  url: string,
  headers: Record<string, string> = {}
): Promise<ZipVideoEntry[]> {
  const hit = zipIndexCache.get(url);
  if (hit && Date.now() - hit.at < ZIP_CACHE_TTL_MS) return hit.entries;

  const probe = await fetchRange(url, 0, 0, headers);
  const fileSize = probe.totalSize;
  if (!fileSize || fileSize < 22) {
    throw new Error("Remote server does not expose file size / HTTP Range support for this ZIP.");
  }

  // Read last 65557 bytes to locate End of Central Directory (EOCD)
  const tailLen = Math.min(fileSize, 65557);
  const tailStart = fileSize - tailLen;
  const { buf: tail } = await fetchRange(url, tailStart, fileSize - 1, headers);

  let eocdOffset = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (
      tail[i] === 0x50 &&
      tail[i + 1] === 0x4b &&
      tail[i + 2] === 0x05 &&
      tail[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("ZIP End of Central Directory not found.");
  }

  let cdSize = tail.readUInt32LE(eocdOffset + 12);
  let cdOffset = tail.readUInt32LE(eocdOffset + 16);

  // Check ZIP64 EOCD locator right before EOCD (20 bytes)
  if ((cdSize === 0xffffffff || cdOffset === 0xffffffff) && eocdOffset >= 20) {
    const loc = eocdOffset - 20;
    if (
      tail[loc] === 0x50 &&
      tail[loc + 1] === 0x4b &&
      tail[loc + 2] === 0x06 &&
      tail[loc + 3] === 0x07
    ) {
      const z64Off = Number(tail.readBigUInt64LE(loc + 8));
      const { buf: z64 } = await fetchRange(url, z64Off, z64Off + 55, headers);
      if (z64.length >= 56 && z64.readUInt32LE(0) === 0x06064b50) {
        cdSize = Number(z64.readBigUInt64LE(40));
        cdOffset = Number(z64.readBigUInt64LE(48));
      }
    }
  }

  const { buf: cdBuf } = await fetchRange(
    url,
    cdOffset,
    cdOffset + cdSize - 1,
    headers
  );

  const rawEntries: Array<{
    name: string;
    compressType: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
  }> = [];

  let pos = 0;
  while (pos + 46 <= cdBuf.length) {
    if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
    const compressType = cdBuf.readUInt16LE(pos + 10);
    let compressedSize = cdBuf.readUInt32LE(pos + 20);
    let uncompressedSize = cdBuf.readUInt32LE(pos + 24);
    const fnameLen = cdBuf.readUInt16LE(pos + 28);
    const extraLen = cdBuf.readUInt16LE(pos + 30);
    const commentLen = cdBuf.readUInt16LE(pos + 32);
    let localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
    const name = cdBuf.subarray(pos + 46, pos + 46 + fnameLen).toString("utf-8");

    // Parse ZIP64 extra field if needed
    const extraStart = pos + 46 + fnameLen;
    let epos = extraStart;
    const extraEnd = extraStart + extraLen;
    while (epos + 4 <= extraEnd) {
      const hdrId = cdBuf.readUInt16LE(epos);
      const dataSz = cdBuf.readUInt16LE(epos + 2);
      if (hdrId === 0x0001) {
        let zp = epos + 4;
        if (uncompressedSize === 0xffffffff && zp + 8 <= epos + 4 + dataSz) {
          uncompressedSize = Number(cdBuf.readBigUInt64LE(zp));
          zp += 8;
        }
        if (compressedSize === 0xffffffff && zp + 8 <= epos + 4 + dataSz) {
          compressedSize = Number(cdBuf.readBigUInt64LE(zp));
          zp += 8;
        }
        if (localHeaderOffset === 0xffffffff && zp + 8 <= epos + 4 + dataSz) {
          localHeaderOffset = Number(cdBuf.readBigUInt64LE(zp));
        }
      }
      epos += 4 + dataSz;
    }

    if (
      !name.endsWith("/") &&
      VIDEO_EXTS.some((ext) => name.toLowerCase().endsWith(ext))
    ) {
      rawEntries.push({
        name,
        compressType,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
    }
    pos += 46 + fnameLen + extraLen + commentLen;
  }

  rawEntries.sort((a, b) => naturalCompare(a.name, b.name));

  const entries: ZipVideoEntry[] = await Promise.all(
    rawEntries.map(async (re, idx) => {
      let dataOffset = -1;
      try {
        const { buf: lfh } = await fetchRange(
          url,
          re.localHeaderOffset,
          re.localHeaderOffset + 29,
          headers
        );
        if (lfh.length === 30 && lfh.readUInt32LE(0) === 0x04034b50) {
          const fnLen = lfh.readUInt16LE(26);
          const exLen = lfh.readUInt16LE(28);
          dataOffset = re.localHeaderOffset + 30 + fnLen + exLen;
        }
      } catch {
        // leave -1
      }
      return {
        entry: re.name,
        filename: path.posix.basename(re.name),
        title: prettyEpisodeTitle(re.name, idx),
        size: re.uncompressedSize,
        compressed_size: re.compressedSize,
        compress_type: re.compressType,
        stored: re.compressType === 0,
        data_offset: dataOffset,
      };
    })
  );

  if (entries.length) {
    zipIndexCache.set(url, { entries, at: Date.now() });
  }
  return entries;
}

export function guessVideoMime(filename: string): string {
  const low = String(filename || "").toLowerCase();
  if (low.endsWith(".mp4") || low.endsWith(".m4v")) return "video/mp4";
  if (low.endsWith(".webm")) return "video/webm";
  if (low.endsWith(".mkv")) return "video/webm";
  if (low.endsWith(".ts")) return "video/mp2t";
  return "application/octet-stream";
}
