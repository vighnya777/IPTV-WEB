import { CHROME_UA } from "./streamSelector.js";

const TS_RE =
  /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})/g;

function toMs(h: string, m: string, s: string, ms: string): number {
  return (Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000 + Number(ms);
}

function fmtVtt(totalMs: number): string {
  const clamped = Math.max(0, Math.floor(totalMs));
  const h = Math.floor(clamped / 3600000);
  let rem = clamped % 3600000;
  const m = Math.floor(rem / 60000);
  rem %= 60000;
  const s = Math.floor(rem / 1000);
  const ms = rem % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

export function convertToWebVtt(rawText: string, offsetMs = 0): string {
  const text = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");

  const shifted = text.replace(
    TS_RE,
    (_all, h1, m1, s1, ms1, h2, m2, s2, ms2) => {
      const start = toMs(h1, m1, s1, ms1) + offsetMs;
      let end = toMs(h2, m2, s2, ms2) + offsetMs;
      if (end < start) end = start + 500;
      return `${fmtVtt(start)} --> ${fmtVtt(end)}`;
    }
  );

  if (shifted.trimStart().toUpperCase().startsWith("WEBVTT")) {
    return shifted;
  }
  const lines = shifted.split("\n");
  const cleaned: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (
      /^\d+$/.test(lines[i].trim()) &&
      i + 1 < lines.length &&
      lines[i + 1].includes("-->")
    ) {
      continue;
    }
    cleaned.push(lines[i]);
  }
  return "WEBVTT\n\n" + cleaned.join("\n").trim() + "\n";
}

export async function fetchRemoteSubtitle(url: string): Promise<string> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 15000);
  try {
    const resp = await fetch(url.trim(), {
      headers: { "User-Agent": CHROME_UA, Accept: "*/*" },
      redirect: "follow",
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = Buffer.from(await resp.arrayBuffer());
    return buf.toString("utf-8").replace(/^\uFEFF/, "");
  } finally {
    clearTimeout(t);
  }
}
