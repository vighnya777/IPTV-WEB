import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import * as database from "../core/database.js";
import { getSecretKey } from "./streamGuard.js";

export const DEFAULT_ADMIN_EMAIL = (
  process.env.ADMIN_EMAIL || "vighnya777@gmail.com"
)
  .trim()
  .toLowerCase();
export const DEFAULT_ADMIN_PASSWORD =
  process.env.ADMIN_PASSWORD || "Admin@12345";
export const DEFAULT_ADMIN_NAME = process.env.ADMIN_NAME || "Admin";
export const ADMIN_OTP_SESSION_TTL = 2 * 3600; // 2 hours

const SESSION_COOKIE_NAME = "iptvmine_session";
const SESSION_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

export interface SessionData {
  user_id?: number;
  user_email?: string;
  guest_id?: string;
  admin_otp_verified_at?: number;
}

declare global {
  namespace Express {
    interface Request {
      sessionData: SessionData;
      saveSession: () => void;
      clearSession: () => void;
    }
  }
}

function signSession(data: SessionData): string {
  const payload = Buffer.from(JSON.stringify(data), "utf-8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSecretKey())
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function parseSession(cookieVal: string | undefined): SessionData {
  if (!cookieVal) return {};
  const dot = cookieVal.indexOf(".");
  if (dot <= 0) return {};
  const payload = cookieVal.slice(0, dot);
  const sig = cookieVal.slice(dot + 1);
  const expected = crypto
    .createHmac("sha256", getSecretKey())
    .update(payload)
    .digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return {};
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function sessionMiddleware(req: Request, res: Response, next: NextFunction): void {
  req.sessionData = parseSession(req.cookies?.[SESSION_COOKIE_NAME]);
  const isHttps =
    req.secure ||
    String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");

  req.saveSession = () => {
    const val = signSession(req.sessionData);
    res.cookie(SESSION_COOKIE_NAME, val, {
      httpOnly: true,
      sameSite: isHttps ? "none" : "lax",
      secure: isHttps,
      maxAge: SESSION_MAX_AGE_MS,
      path: "/",
    });
  };

  req.clearSession = () => {
    req.sessionData = {};
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      sameSite: isHttps ? "none" : "lax",
      secure: isHttps,
      path: "/",
    });
  };
  next();
}

export function getClientIp(req: Request): string {
  for (const hdr of ["cf-connecting-ip", "x-real-ip", "x-forwarded-for"]) {
    const raw = req.headers[hdr];
    const val = Array.isArray(raw) ? raw[0] : String(raw || "");
    if (val.trim()) return val.split(",")[0].trim();
  }
  return String(req.ip || req.socket?.remoteAddress || "127.0.0.1").trim();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto
    .pbkdf2Sync(password, salt, 120000, 32, "sha256")
    .toString("hex");
  return `pbkdf2:sha256:120000$${salt}$${derived}`;
}

export function verifyPassword(passwordHash: string, password: string): boolean {
  try {
    const parts = String(passwordHash || "").split("$");
    if (parts.length !== 3) return false;
    const [, salt, storedHex] = parts;
    const iterMatch = parts[0].match(/:(\d+)$/);
    const iterations = iterMatch ? Number(iterMatch[1]) : 120000;
    const derived = crypto
      .pbkdf2Sync(password, salt, iterations, Buffer.from(storedHex, "hex").length, "sha256")
      .toString("hex");
    const a = Buffer.from(derived, "hex");
    const b = Buffer.from(storedHex, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function hashOtp(code: string): string {
  return crypto
    .createHash("sha256")
    .update(String(code || "").trim(), "utf-8")
    .digest("hex");
}

export function generateOtpCode(): string {
  const n = crypto.randomInt(100000, 1000000);
  return String(n);
}

export function ensureDefaultAdmin(): void {
  const existing = database.getUserByEmail(DEFAULT_ADMIN_EMAIL);
  if (!existing) {
    database.createUser(
      DEFAULT_ADMIN_NAME,
      DEFAULT_ADMIN_EMAIL,
      hashPassword(DEFAULT_ADMIN_PASSWORD),
      "admin",
      1
    );
  } else if (existing.role !== "admin" || !existing.is_verified) {
    database.updateUserFields(existing.id, {
      role: "admin",
      is_verified: 1,
      is_active: 1,
    });
  }
}

export function getCurrentUser(req: Request): database.UserRecord | null {
  const uid = req.sessionData?.user_id;
  if (!uid) return null;
  const user = database.getUserById(Number(uid));
  if (!user || !user.is_active) {
    req.clearSession();
    return null;
  }
  return user;
}

export function isDefaultAdminUser(user: database.UserRecord | null): boolean {
  if (!user) return false;
  return (
    user.email.trim().toLowerCase() === DEFAULT_ADMIN_EMAIL &&
    user.role === "admin"
  );
}

export function isAdminOtpVerified(req: Request): boolean {
  const user = getCurrentUser(req);
  if (!isDefaultAdminUser(user)) return false;
  const verifiedAt = Number(req.sessionData?.admin_otp_verified_at || 0);
  return verifiedAt > 0 && Date.now() / 1000 - verifiedAt < ADMIN_OTP_SESSION_TTL;
}

export function requireAdminOtp(req: Request, res: Response, next: NextFunction): void {
  const user = getCurrentUser(req);
  if (!isDefaultAdminUser(user)) {
    res.status(403).json({ error: "Admin access required" });
    return;
  }
  if (!isAdminOtpVerified(req)) {
    res
      .status(401)
      .json({ error: "Admin OTP verification required", needs_admin_otp: true });
    return;
  }
  next();
}

export function serializeUser(
  req: Request,
  user: database.UserRecord | null
): Record<string, any> | null {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    is_verified: Boolean(user.is_verified),
    is_active: Boolean(user.is_active),
    is_default_admin: isDefaultAdminUser(user),
    admin_otp_verified: isAdminOtpVerified(req),
  };
}

export function getOwnerKey(req: Request): string {
  const uid = req.sessionData?.user_id;
  if (uid) return `user:${uid}`;
  const clientHdr = String(req.headers["x-client-id"] || "").trim();
  if (clientHdr.length >= 12 && /^[a-zA-Z0-9_-]+$/.test(clientHdr)) {
    return `guest:${clientHdr.slice(0, 48)}`;
  }
  let gid = req.sessionData?.guest_id;
  if (!gid) {
    gid = crypto.randomBytes(16).toString("hex");
    req.sessionData.guest_id = gid;
    req.saveSession();
  }
  return `guest:${gid}`;
}
