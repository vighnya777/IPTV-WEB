import net from "node:net";
import type { Request } from "express";
import * as database from "../core/database.js";
import * as security from "../auth/security.js";

const geoCache = new Map<string, { info: Record<string, string>; at: number }>();
const GEO_TTL_MS = 24 * 3600 * 1000;
const SKIP_PREFIXES = ["/static/", "/api/proxy", "/api/health", "/api/stats", "/favicon.ico", "/assets/"];

function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.replace(/^::ffff:/, "");
  if (clean === "::1" || clean === "127.0.0.1" || clean === "localhost") return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split(".").map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
  }
  return !net.isIP(clean);
}

export async function lookupIpGeo(ip: string): Promise<Record<string, string>> {
  if (!ip || isPrivateIp(ip)) {
    return { country: "Local Network", region: "LAN", city: "Localhost", isp: "Local" };
  }
  const hit = geoCache.get(ip);
  if (hit && Date.now() - hit.at < GEO_TTL_MS) return hit.info;

  const urls = [
    `https://ipwho.is/${encodeURIComponent(ip)}`,
    `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city,isp`,
  ];
  for (const url of urls) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      try {
        const r = await fetch(url, { signal: ctrl.signal });
        if (r.ok) {
          const d: any = await r.json();
          if (d && (d.success === true || d.status === "success")) {
            const info = {
              country: String(d.country || ""),
              region: String(d.region || d.regionName || ""),
              city: String(d.city || ""),
              isp: String(d.connection?.isp || d.isp || ""),
            };
            geoCache.set(ip, { info, at: Date.now() });
            return info;
          }
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      continue;
    }
  }
  return { country: "Unknown", region: "", city: "", isp: "" };
}

export function formatLocation(geo: Record<string, string>): string {
  const parts = [geo.city, geo.region, geo.country].filter(Boolean);
  return parts.join(", ") || "Unknown";
}

export function recordVisitAsync(req: Request): void {
  const reqPath = req.path || "/";
  if (SKIP_PREFIXES.some((p) => reqPath.startsWith(p))) return;
  if (reqPath.startsWith("/api/admin/") || reqPath === "/api/auth/me") return;

  const ip = security.getClientIp(req);
  const method = req.method || "GET";
  const ua = String(req.headers["user-agent"] || "");
  const userEmail = String(req.sessionData?.user_email || "");

  setImmediate(async () => {
    try {
      const geo = await lookupIpGeo(ip);
      database.addVisitorLog(
        ip,
        geo.country || "",
        geo.region || "",
        geo.city || "",
        geo.isp || "",
        reqPath,
        method,
        userEmail,
        ua
      );
    } catch {
      // non-blocking
    }
  });
}
