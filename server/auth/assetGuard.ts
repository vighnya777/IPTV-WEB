import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Request } from "express";
import { getSecretKey } from "./streamGuard.js";

const TOKEN_TTL = 300; // 5 minutes
const JS_PARTS_DIR = path.resolve(process.cwd(), "backend", "assets", "js");
const JS_PART_FILES = [
  "01_core_nav.js",
  "02_movies_detail.js",
  "03_player_library.js",
  "04_auth_admin_legal.js",
];

let cachedBundle: { mtime: number; body: string } | null = null;

function signPayload(payload: string): string {
  const macKey = crypto
    .createHash("sha256")
    .update(Buffer.concat([getSecretKey(), Buffer.from("|js-asset")]))
    .digest();
  return crypto
    .createHmac("sha256", macKey)
    .update(payload, "ascii")
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

export function issueJsToken(): string {
  const exp = Math.floor(Date.now() / 1000 + TOKEN_TTL);
  const nonce = crypto.randomBytes(12).toString("base64url");
  const payload = `${exp}.${nonce}`;
  return `${payload}.${signPayload(payload)}`;
}

export function consumeJsToken(req: Request, token: string): boolean {
  const dest = String(req.headers["sec-fetch-dest"] || "").toLowerCase();
  // Block direct address-bar navigation (Sec-Fetch-Dest: document), while allowing iframe-embedded <script> tags
  if (dest && dest !== "script" && dest !== "empty") {
    return false;
  }
  const parts = String(token || "").trim().split(".");
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  if (!/^\d+$/.test(expStr) || !nonce || !sig) return false;
  if (Date.now() / 1000 > Number(expStr)) return false;
  const expected = signPayload(`${expStr}.${nonce}`);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getProtectedJs(): string {
  const paths = JS_PART_FILES.map((f) => path.join(JS_PARTS_DIR, f));
  const mtime = Math.max(...paths.map((p) => fs.statSync(p).mtimeMs));
  if (cachedBundle && cachedBundle.mtime === mtime) {
    return cachedBundle.body;
  }
  const raw = paths.map((p) => fs.readFileSync(p, "utf-8")).join("\n");
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("//")) continue;
    lines.push(s);
  }
  const body = lines.join("\n");
  cachedBundle = { mtime, body };
  return body;
}
