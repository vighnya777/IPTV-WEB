import crypto from "node:crypto";
import zlib from "node:zlib";
import * as database from "../core/database.js";

let cachedSecret: Buffer | null = null;

export function getSecretKey(): Buffer {
  if (cachedSecret) return cachedSecret;
  const envKey = (
    process.env.APP_SECRET_KEY ||
    process.env.FLASK_SECRET_KEY ||
    ""
  ).trim();
  if (envKey) {
    cachedSecret = Buffer.from(envKey, "utf-8");
    return cachedSecret;
  }
  let saved = database.getSetting("app_secret_key", "");
  if (!saved) {
    saved = database.getSetting("flask_secret_key", "");
  }
  if (!saved) {
    // Deterministic machine/workspace fallback so sealed ref tokens survive dev restarts cleanly
    saved = crypto
      .createHash("sha256")
      .update(`iptvmine-pro-web:${process.cwd()}:stream-guard-v2`)
      .digest("hex");
    database.setSettingIfAbsent("app_secret_key", saved);
  }
  cachedSecret = Buffer.from(saved, "utf-8");
  return cachedSecret;
}

function keystream(encKey: Buffer, nonce: Buffer, length: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  let counter = 0;
  while (total < length) {
    const ctrBuf = Buffer.alloc(4);
    ctrBuf.writeUInt32BE(counter, 0);
    const block = crypto
      .createHmac("sha256", encKey)
      .update(Buffer.concat([nonce, ctrBuf]))
      .digest();
    chunks.push(block);
    total += block.length;
    counter += 1;
  }
  return Buffer.concat(chunks).subarray(0, length);
}

function sealObj(payload: Record<string, any>): string {
  const raw = zlib.deflateSync(Buffer.from(JSON.stringify(payload), "utf-8"), {
    level: 6,
  });
  const secret = getSecretKey();
  const encKey = crypto
    .createHash("sha256")
    .update(Buffer.concat([secret, Buffer.from("|stream-enc")]))
    .digest();
  const macKey = crypto
    .createHash("sha256")
    .update(Buffer.concat([secret, Buffer.from("|stream-mac")]))
    .digest();
  const nonce = crypto.randomBytes(12);
  const ks = keystream(encKey, nonce, raw.length);
  const ct = Buffer.alloc(raw.length);
  for (let i = 0; i < raw.length; i++) ct[i] = raw[i] ^ ks[i];
  const tag = crypto
    .createHmac("sha256", macKey)
    .update(Buffer.concat([nonce, ct]))
    .digest()
    .subarray(0, 16);
  return Buffer.concat([nonce, ct, tag]).toString("base64url");
}

function unsealObj(token: string): Record<string, any> | null {
  const tok = String(token || "").trim();
  if (!tok) return null;
  try {
    const blob = Buffer.from(tok, "base64url");
    if (blob.length < 12 + 16 + 1) return null;
    const nonce = blob.subarray(0, 12);
    const ct = blob.subarray(12, blob.length - 16);
    const tag = blob.subarray(blob.length - 16);
    const secret = getSecretKey();
    const encKey = crypto
      .createHash("sha256")
      .update(Buffer.concat([secret, Buffer.from("|stream-enc")]))
      .digest();
    const macKey = crypto
      .createHash("sha256")
      .update(Buffer.concat([secret, Buffer.from("|stream-mac")]))
      .digest();
    const expectedTag = crypto
      .createHmac("sha256", macKey)
      .update(Buffer.concat([nonce, ct]))
      .digest()
      .subarray(0, 16);
    if (!crypto.timingSafeEqual(tag, expectedTag)) return null;
    const ks = keystream(encKey, nonce, ct.length);
    const raw = Buffer.alloc(ct.length);
    for (let i = 0; i < ct.length; i++) raw[i] = ct[i] ^ ks[i];
    const data = JSON.parse(zlib.inflateSync(raw).toString("utf-8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function sealStream(url: string, headers?: Record<string, string> | null): string {
  const payload: Record<string, any> = { u: String(url || "").trim() };
  if (headers && typeof headers === "object") {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      if (k && v) clean[String(k)] = String(v);
    }
    if (Object.keys(clean).length > 0) payload.h = clean;
  }
  return sealObj(payload);
}

export function unsealStream(token: string): [string, Record<string, string>] | null {
  const data = unsealObj(token);
  if (!data) return null;
  const url = String(data.u || "").trim();
  if (!/^https?:\/\//i.test(url)) return null;
  const hdrs: Record<string, string> = {};
  if (data.h && typeof data.h === "object") {
    for (const [k, v] of Object.entries(data.h)) {
      if (k && v) hdrs[String(k)] = String(v);
    }
  }
  return [url, hdrs];
}

export function sealRef(value: string): string {
  const s = String(value || "").trim();
  if (!s || s.startsWith("ref:") || s.startsWith("/api/")) return s;
  return "ref:" + sealObj({ r: s });
}

export function unsealRef(value: string): string | null {
  const s = String(value || "").trim();
  if (!s.startsWith("ref:")) return s;
  const data = unsealObj(s.slice(4));
  if (!data) return null;
  const raw = data.r;
  return raw ? String(raw) : null;
}
