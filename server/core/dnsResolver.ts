import dns from "node:dns/promises";

export const DOH_MODES: Record<string, any> = {
  cloudflare: {
    key: "cloudflare",
    title: "Cloudflare (1.1.1.1)",
    subtitle: "Fast, privacy-first DNS resolver with zero logging",
    badge: "Recommended",
    urls: [
      "https://1.1.1.1/dns-query?name={host}&type=A",
      "https://cloudflare-dns.com/dns-query?name={host}&type=A",
      "https://1.0.0.1/dns-query?name={host}&type=A",
    ],
  },
  google: {
    key: "google",
    title: "Google (8.8.8.8)",
    subtitle: "Reliable, globally distributed public DNS by Google",
    badge: "Reliable",
    urls: [
      "https://8.8.8.8/resolve?name={host}&type=A",
      "https://dns.google/resolve?name={host}&type=A",
    ],
  },
  adguard: {
    key: "adguard",
    title: "AdGuard DNS",
    subtitle: "Privacy protection with built-in ad and tracker blocking",
    badge: "Ad-Blocking",
    urls: [
      "https://dns.adguard-dns.com/resolve?name={host}&type=A",
      "https://94.140.14.14/resolve?name={host}&type=A",
    ],
  },
  custom: {
    key: "custom",
    title: "Custom Resolver",
    subtitle: "User-defined DNS over HTTPS (DoH) URL",
    badge: "Custom",
    urls: [],
  },
  off: {
    key: "off",
    title: "Off (System Default)",
    subtitle: "Use default DNS provided by your ISP or device",
    badge: "Default",
    urls: [],
  },
};

const dnsCache = new Map<string, { ips: string[]; at: number }>();
let dohCooldownUntil = 0;
const CACHE_TTL_MS = 300 * 1000;
const COOLDOWN_MS = 300 * 1000;

export function clearDnsCache(): void {
  dnsCache.clear();
  dohCooldownUntil = 0;
}

async function systemResolve(host: string): Promise<string[]> {
  try {
    const res = await dns.lookup(host, { all: true });
    return [...new Set(res.map((r) => r.address))];
  } catch {
    return [];
  }
}

export async function resolveDoh(
  hostname: string,
  mode = "cloudflare",
  customUrl = ""
): Promise<string[]> {
  const host = String(hostname || "").trim().toLowerCase();
  if (!host) return [];
  if (mode === "off" || Date.now() < dohCooldownUntil) {
    return systemResolve(host);
  }
  const cacheKey = `${mode}:${host}`;
  const cached = dnsCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.ips;

  let candidates: string[] = [];
  if (mode === "custom") {
    const base = String(customUrl || "").trim();
    if (base) {
      const sep = base.includes("?") ? "&" : "?";
      candidates.push(`${base}${sep}name={host}&type=A`);
    }
  } else {
    candidates = (DOH_MODES[mode] || DOH_MODES.cloudflare).urls;
  }

  for (const tpl of candidates) {
    try {
      const url = tpl.replace("{host}", encodeURIComponent(host));
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3000);
      try {
        const resp = await fetch(url, {
          headers: {
            Accept: "application/dns-json",
            "User-Agent": "IPTVMinePro-Web-DoH/1.0",
          },
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data: any = await resp.json();
          const ips = (data?.Answer || [])
            .filter((ans: any) => (ans.type === 1 || ans.type === 28) && ans.data)
            .map((ans: any) => String(ans.data).trim());
          if (ips.length) {
            dnsCache.set(cacheKey, { ips, at: Date.now() });
            return ips;
          }
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      continue;
    }
  }

  dohCooldownUntil = Date.now() + COOLDOWN_MS;
  return systemResolve(host);
}

export async function testDns(
  mode: string,
  customUrl = ""
): Promise<Record<string, any>> {
  const start = Date.now();
  if (mode === "custom" && !String(customUrl || "").trim()) {
    return { success: false, latency_ms: -1, message: "Enter a Custom DoH URL first" };
  }
  if (mode === "off") {
    const ips = await systemResolve("google.com");
    return { success: Boolean(ips.length), latency_ms: Date.now() - start, ips: ips.slice(0, 3) };
  }
  clearDnsCache();
  let ips = await resolveDoh("google.com", mode, customUrl);
  if (!ips.length) ips = await resolveDoh("cloudflare.com", mode, customUrl);
  const elapsed = Date.now() - start;
  return {
    success: Boolean(ips.length),
    latency_ms: elapsed,
    ips: ips.slice(0, 3),
  };
}
