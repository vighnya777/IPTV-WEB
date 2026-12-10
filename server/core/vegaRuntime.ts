import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { CHROME_UA, type StreamItem } from "./streamSelector.js";
import {
  extractDirectFromHostUrl,
  gdFlixExtracter,
  gofileExtracter,
  hubcloudExtracter,
  isDirectMediaUrl,
  isExtractableHostUrl,
  pixeldrainExtractor,
  superVideoExtractor,
} from "./hostExtractors.js";

function createCookieJar() {
  const store = new Map<string, Map<string, string>>();
  return {
    save(url: string, setCookieHeaders: string[]) {
      if (!setCookieHeaders?.length) return;
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return;
      }
      if (!store.has(host)) store.set(host, new Map());
      const jar = store.get(host)!;
      for (const raw of setCookieHeaders) {
        const first = String(raw || "").split(";")[0].trim();
        const eq = first.indexOf("=");
        if (eq > 0) {
          jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
        }
      }
    },
    getMap(url: string): Record<string, string> {
      let host = "";
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        return {};
      }
      const out: Record<string, string> = {};
      for (const [h, jar] of store.entries()) {
        if (host === h || host.endsWith("." + h)) {
          for (const [k, v] of jar.entries()) out[k] = v;
        }
      }
      return out;
    },
    getHeader(url: string): string {
      return Object.entries(this.getMap(url))
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    },
  };
}

function normalizeHeaders(raw: Record<string, any> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const lowerKeys = new Map<string, string>();
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null || typeof v === "object") continue;
    const lk = k.toLowerCase();
    const prevKey = lowerKeys.get(lk);
    if (prevKey) delete out[prevKey];
    lowerKeys.set(lk, k);
    out[k] = String(v);
  }
  return out;
}

function getHeaderCI(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

function deleteHeaderCI(headers: Record<string, string>, name: string): void {
  const target = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) delete headers[k];
  }
}

function createAxios(
  defaultConfig: Record<string, any> = {},
  cookieJar = createCookieJar()
) {
  const baseHeaders: Record<string, any> = {
    common: {},
    get: {},
    post: {},
    ...(defaultConfig.headers || {}),
  };
  const reqInterceptors: Array<any> = [];
  const resInterceptors: Array<any> = [];

  async function request(urlOrConfig: any, maybeConfig: Record<string, any> = {}) {
    let cfg: Record<string, any> =
      typeof urlOrConfig === "string"
        ? { ...defaultConfig, ...maybeConfig, url: urlOrConfig }
        : { ...defaultConfig, ...(urlOrConfig || {}) };

    const mergedHdrs = normalizeHeaders({
      ...(baseHeaders.common || {}),
      ...baseHeaders,
      ...(cfg.headers || {}),
    });
    cfg.headers = mergedHdrs;

    for (const pair of reqInterceptors) {
      if (pair && typeof pair.fulfilled === "function") {
        cfg = await pair.fulfilled(cfg);
      }
    }

    let finalUrl = String(cfg.url || "");
    const effectiveBase = String(cfg.baseURL || defaultConfig.baseURL || "");
    if (effectiveBase && !/^https?:\/\//i.test(finalUrl)) {
      finalUrl =
        effectiveBase.replace(/\/+$/, "") + "/" + finalUrl.replace(/^\/+/, "");
    }
    if (cfg.params && typeof cfg.params === "object") {
      const u = new URL(finalUrl);
      for (const [k, v] of Object.entries(cfg.params)) {
        if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
      }
      finalUrl = u.toString();
    }

    const headers = normalizeHeaders({
      "User-Agent": CHROME_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      ...(cfg.headers || {}),
    });

    // Honor IPTVMine-Pro x-max-redirects: 0 header AND standard axios maxRedirects: 0
    const xMaxRedir = getHeaderCI(headers, "x-max-redirects");
    if (xMaxRedir !== undefined) deleteHeaderCI(headers, "x-max-redirects");
    const hasXMaxZero = xMaxRedir === "0";
    const disableRedirect =
      cfg.maxRedirects === 0 || cfg.maxRedirects === "0" || hasXMaxZero;

    const jarCookie = cookieJar.getHeader(finalUrl);
    if (jarCookie && !getHeaderCI(headers, "cookie")) {
      headers.Cookie = jarCookie;
    }

    const method = String(cfg.method || "GET").toUpperCase();
    const fetchOpts: RequestInit = {
      method,
      headers,
      redirect: disableRedirect ? "manual" : "follow",
    };

    if (
      cfg.data !== undefined &&
      cfg.data !== null &&
      method !== "GET" &&
      method !== "HEAD"
    ) {
      if (cfg.data instanceof URLSearchParams) {
        fetchOpts.body = cfg.data.toString();
        if (!getHeaderCI(headers, "content-type")) {
          headers["Content-Type"] =
            "application/x-www-form-urlencoded;charset=UTF-8";
        }
      } else if (
        typeof cfg.data === "string" ||
        cfg.data instanceof ArrayBuffer ||
        ArrayBuffer.isView(cfg.data) ||
        cfg.data instanceof FormData
      ) {
        fetchOpts.body = cfg.data as any;
      } else {
        fetchOpts.body = JSON.stringify(cfg.data);
        if (!getHeaderCI(headers, "content-type")) {
          headers["Content-Type"] = "application/json";
        }
      }
    }

    const controller = new AbortController();
    const timeoutMs = Math.min(Number(cfg.timeout || 20000), 25000);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    fetchOpts.signal = controller.signal;

    try {
      const resp = await fetch(finalUrl, fetchOpts);
      const setCookies =
        typeof (resp.headers as any).getSetCookie === "function"
          ? (resp.headers as any).getSetCookie()
          : resp.headers.get("set-cookie")
            ? [resp.headers.get("set-cookie")!]
            : [];
      cookieJar.save(resp.url || finalUrl, setCookies);

      let data: any;
      if (cfg.responseType === "arraybuffer") {
        data = await resp.arrayBuffer();
      } else {
        const text = await resp.text();
        data = text;
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        if (
          cfg.responseType !== "text" &&
          (ct.includes("json") ||
            text.trim().startsWith("{") ||
            text.trim().startsWith("["))
        ) {
          try {
            data = JSON.parse(text);
          } catch {
            // keep text
          }
        }
      }

      const respHeaders: Record<string, string> = {};
      resp.headers.forEach((v, k) => {
        respHeaders[k.toLowerCase()] = v;
      });
      const resolvedUrl = resp.url || finalUrl;
      let resultObj: any = {
        data,
        status: resp.status,
        statusText: resp.statusText,
        headers: respHeaders,
        request: {
          responseURL: resolvedUrl,
          res: { responseUrl: resolvedUrl },
        },
        config: cfg,
      };

      const validateStatus =
        typeof cfg.validateStatus === "function"
          ? cfg.validateStatus
          : hasXMaxZero
            ? (s: number) => s >= 200 && s < 400
            : (s: number) => s >= 200 && s < 300;

      if (!validateStatus(resp.status)) {
        const err: any = new Error(`Request failed with status code ${resp.status}`);
        err.isAxiosError = true;
        err.response = resultObj;
        err.status = resp.status;
        err.config = cfg;
        throw err;
      }

      for (const pair of resInterceptors) {
        if (pair && typeof pair.fulfilled === "function") {
          resultObj = await pair.fulfilled(resultObj);
        }
      }
      return resultObj;
    } catch (err) {
      let curErr = err;
      for (const pair of resInterceptors) {
        if (pair && typeof pair.rejected === "function") {
          try {
            return await pair.rejected(curErr);
          } catch (nextErr) {
            curErr = nextErr;
          }
        }
      }
      throw curErr;
    } finally {
      clearTimeout(timer);
    }
  }

  const inst: any = (urlOrCfg: any, cfg?: any) => request(urlOrCfg, cfg);
  inst.request = request;
  inst.get = (url: string, cfg?: any) => request(url, { ...(cfg || {}), method: "GET" });
  inst.post = (url: string, data?: any, cfg?: any) =>
    request(url, { ...(cfg || {}), method: "POST", data });
  inst.put = (url: string, data?: any, cfg?: any) =>
    request(url, { ...(cfg || {}), method: "PUT", data });
  inst.delete = (url: string, cfg?: any) =>
    request(url, { ...(cfg || {}), method: "DELETE" });
  inst.head = (url: string, cfg?: any) =>
    request(url, { ...(cfg || {}), method: "HEAD" });
  inst.patch = (url: string, data?: any, cfg?: any) =>
    request(url, { ...(cfg || {}), method: "PATCH", data });
  inst.create = (c?: any) => createAxios({ ...defaultConfig, ...(c || {}) }, cookieJar);
  inst.defaults = { headers: baseHeaders };
  inst.interceptors = {
    request: {
      use: (fulfilled: any, rejected?: any) => {
        reqInterceptors.push({ fulfilled, rejected });
        return reqInterceptors.length - 1;
      },
      eject: (id: number) => {
        reqInterceptors[id] = null;
      },
    },
    response: {
      use: (fulfilled: any, rejected?: any) => {
        resInterceptors.push({ fulfilled, rejected });
        return resInterceptors.length - 1;
      },
      eject: (id: number) => {
        resInterceptors[id] = null;
      },
    },
  };
  return inst;
}

const sharedKvMap = new Map<string, any>();

export interface VegaExecPayload {
  action: "catalog" | "posts" | "search" | "meta" | "episodes" | "stream";
  providerValue: string;
  modules: Record<string, string>;
  baseUrls: Record<string, string>;
  params?: Record<string, any>;
}

export async function executeVegaAction(payload: VegaExecPayload): Promise<any> {
  const {
    action,
    modules = {},
    baseUrls = {},
    params = {},
    providerValue = "",
  } = payload;

  const cookieJar = createCookieJar();
  const axios = createAxios({}, cookieJar);

  const commonHeaders: Record<string, string> = {
    "User-Agent": CHROME_UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "sec-ch-ua":
      '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
  };

  // Cookie-jar & x-max-redirects aware fetch wrapper for scrapers that call fetch() directly
  const fetchWithCookies = async (input: any, init: any = {}): Promise<Response> => {
    const urlStr = typeof input === "string" ? input : String(input?.url || input);
    const hdrs = normalizeHeaders({
      ...commonHeaders,
      ...(init?.headers instanceof Headers
        ? Object.fromEntries(init.headers.entries())
        : init?.headers || {}),
    });
    const xMax = getHeaderCI(hdrs, "x-max-redirects");
    if (xMax !== undefined) deleteHeaderCI(hdrs, "x-max-redirects");
    const jarCookie = cookieJar.getHeader(urlStr);
    if (jarCookie && !getHeaderCI(hdrs, "cookie")) {
      hdrs.Cookie = jarCookie;
    }
    const resp = await fetch(urlStr, {
      ...init,
      headers: hdrs,
      redirect: xMax === "0" ? "manual" : init?.redirect || "follow",
    });
    const setCookies =
      typeof (resp.headers as any).getSetCookie === "function"
        ? (resp.headers as any).getSetCookie()
        : resp.headers.get("set-cookie")
          ? [resp.headers.get("set-cookie")!]
          : [];
    cookieJar.save(resp.url || urlStr, setCookies);
    return resp;
  };

  const extractorHelpers = { axios, fetchWithCookies, commonHeaders };

  const extractors = {
    hubcloudExtracter: (link: string, sig?: AbortSignal) =>
      hubcloudExtracter(link, sig, extractorHelpers),
    hubcloudExtractor: (link: string, sig?: AbortSignal) =>
      hubcloudExtracter(link, sig, extractorHelpers),
    gofileExtracter: (id: string) => gofileExtracter(id),
    gofileExtractor: (id: string) => gofileExtracter(id),
    superVideoExtractor: (data: any) => superVideoExtractor(data),
    gdFlixExtracter: (link: string, sig?: AbortSignal) =>
      gdFlixExtracter(link, sig, extractorHelpers),
    gdFlixExtractor: (link: string, sig?: AbortSignal) =>
      gdFlixExtracter(link, sig, extractorHelpers),
    pixeldrainExtractor: (link: string) => pixeldrainExtractor(link),
  };

  const kvStore = {
    get: async (k: string) =>
      sharedKvMap.has(String(k)) ? sharedKvMap.get(String(k)) : undefined,
    set: async (k: string, v: any) => {
      if (v === undefined) sharedKvMap.delete(String(k));
      else sharedKvMap.set(String(k), v);
    },
    delete: async (k: string) => sharedKvMap.delete(String(k)),
    remove: async (k: string) => sharedKvMap.delete(String(k)),
    keys: async () => Array.from(sharedKvMap.keys()),
    clear: async () => sharedKvMap.clear(),
  };

  const CryptoShim = {
    digestStringAsync: async (algo: string, data: any) => {
      const a = String(algo || "sha256").toLowerCase().replace("-", "");
      return crypto.createHash(a).update(String(data ?? "")).digest("hex");
    },
    digest: async (algo: string, data: any) => {
      const a = String(algo || "sha256").toLowerCase().replace("-", "");
      const buf =
        Buffer.isBuffer(data) || ArrayBuffer.isView(data) || data instanceof ArrayBuffer
          ? Buffer.from(data as any)
          : Buffer.from(String(data ?? ""), "utf8");
      const out = crypto.createHash(a).update(buf).digest();
      return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
    },
    getRandomValues: (typedArray: any) => crypto.randomFillSync(typedArray),
    randomUUID: () => crypto.randomUUID(),
    CryptoDigestAlgorithm: {
      SHA1: "SHA-1",
      SHA256: "SHA-256",
      SHA384: "SHA-384",
      SHA512: "SHA-512",
      MD5: "MD5",
    },
    CryptoEncoding: { HEX: "hex", BASE64: "base64" },
  };

  const providerContext = {
    axios,
    fetch: fetchWithCookies,
    cheerio,
    kvStore,
    Buffer,
    providerValue,
    commonHeaders,
    extractors,
    getBaseUrl: async (name?: string) => {
      const key = String(name || providerValue).trim();
      if (baseUrls[key]) return baseUrls[key];
      const lower = key.toLowerCase();
      const norm = lower.replace(/[^a-z0-9]/g, "");
      for (const [k, v] of Object.entries(baseUrls)) {
        const kl = k.toLowerCase();
        if (kl === lower || kl.replace(/[^a-z0-9]/g, "") === norm) return v;
      }
      return `https://${key}.com`;
    },
    getCookies: async (url: string) => cookieJar.getMap(url),
    openWebView: async (url: string, options: Record<string, any> = {}) => {
      let curUrl = String(url || "");
      let lastHtml = "";
      for (let hop = 0; hop < 4; hop++) {
        try {
          const res = await axios.get(curUrl, {
            headers: { ...commonHeaders, ...(options?.headers || {}) },
            responseType: "text",
            timeout: Math.min(Number(options?.timeoutMs || 16000), 22000),
          });
          curUrl = res.request?.responseURL || curUrl;
          lastHtml =
            typeof res.data === "string" ? res.data : JSON.stringify(res.data || "");
          // Follow meta-refresh or simple JS location redirect if page is an interstitial
          const metaRedir = lastHtml.match(
            /<meta[^>]+http-equiv=["']refresh["'][^>]+url=([^"'>\s]+)/i
          );
          const jsRedir = lastHtml.match(
            /(?:window\.location(?:\.href)?|location\.replace)\s*(?:=|\()\s*["'](https?:\/\/[^"']+)["']/i
          );
          const next = metaRedir?.[1] || jsRedir?.[1] || "";
          if (next && next !== curUrl && lastHtml.length < 15000) {
            curUrl = new URL(next, curUrl).toString();
            continue;
          }
          break;
        } catch {
          break;
        }
      }
      const cookieMap = cookieJar.getMap(curUrl);
      const cookieStr = cookieJar.getHeader(curUrl);
      return {
        data: lastHtml,
        cookies: cookieStr,
        cookie: cookieStr,
        cookieMap,
        userAgent: CHROME_UA,
        url: curUrl,
      };
    },
    Crypto: CryptoShim,
  };

  const sandboxGlobal: any = Object.create(globalThis);
  sandboxGlobal.window = sandboxGlobal;
  sandboxGlobal.self = sandboxGlobal;
  sandboxGlobal.providerContext = providerContext;
  sandboxGlobal.Crypto = CryptoShim;
  sandboxGlobal.fetch = fetchWithCookies;

  const loaded: Record<string, any> = {};
  const pGlobal: Record<string, any> = {};
  const requireShim = (id: string) => {
    const m = String(id || "").trim();
    if (m === "axios") return axios;
    if (m === "cheerio") return cheerio;
    if (m === "buffer" || m === "node:buffer") return { Buffer };
    if (m === "url" || m === "node:url") return { URL, URLSearchParams };
    if (m.includes("crypto")) return CryptoShim;
    return {};
  };

  for (const [modName, code] of Object.entries(modules)) {
    if (!code) continue;
    const exportsObj: Record<string, any> = {};
    const moduleObj: { exports: any } = { exports: exportsObj };
    try {
      const fn = new Function(
        "exports",
        "module",
        "require",
        "providerContext",
        "providerGlobal",
        "fetch",
        "AbortController",
        "global",
        "window",
        "self",
        "Crypto",
        code
      );
      fn(
        exportsObj,
        moduleObj,
        requireShim,
        providerContext,
        pGlobal,
        fetchWithCookies,
        AbortController,
        sandboxGlobal,
        sandboxGlobal,
        sandboxGlobal,
        CryptoShim
      );
      let exp = moduleObj.exports;
      if (exp && exp.__esModule && exp.default && typeof exp.default === "object") {
        exp = Object.assign({}, exp, exp.default);
      }
      loaded[modName] = exp;
    } catch (e) {
      loaded[modName] = { __error: String(e) };
    }
  }

  const resolveExport = (m: any, names: string[], allowAny = false) => {
    if (!m) return null;
    if (typeof m === "function") return m;
    for (const n of names) {
      if (typeof m[n] === "function") return m[n];
      if (m.default && typeof m.default[n] === "function") return m.default[n];
    }
    if (typeof m.default === "function") return m.default;
    if (allowAny) {
      for (const [k, v] of Object.entries(m)) {
        if (k !== "default" && typeof v === "function") return v;
      }
    }
    return null;
  };

  const attachJarCookies = (streams: StreamItem[]) =>
    (streams || []).map((s) => {
      if (!s || typeof s !== "object" || !s.link) return s;
      const hdrs: Record<string, string> = {
        ...(s.headers && typeof s.headers === "object" ? s.headers : {}),
      };
      const hasCookie = Object.keys(hdrs).some((k) => k.toLowerCase() === "cookie");
      if (!hasCookie && /^https?:\/\//i.test(String(s.link))) {
        const jarHdr = cookieJar.getHeader(String(s.link));
        if (jarHdr) hdrs.Cookie = jarHdr;
      }
      return Object.keys(hdrs).length ? { ...s, headers: hdrs } : s;
    });

  const controller = new AbortController();
  const signal = controller.signal;
  const runTimeout = setTimeout(() => controller.abort(), 32000);

  try {
    if (action === "catalog") {
      const mod = loaded.catalog || {};
      let catalog: any[] = [];
      let genres: any[] = [];
      const catFn = resolveExport(mod, ["getCatalog"]);
      if (catFn) {
        const r = await catFn({ providerContext, signal });
        if (Array.isArray(r)) catalog = r;
        else if (r) {
          catalog = r.catalog || [];
          genres = r.genres || [];
        }
      } else if (mod.catalog || mod.default?.catalog) {
        const cSrc = mod.catalog || mod.default.catalog;
        catalog =
          typeof cSrc === "function" ? await cSrc({ providerContext, signal }) : cSrc;
      } else if (Array.isArray(mod) || Array.isArray(mod.default)) {
        catalog = Array.isArray(mod) ? mod : mod.default;
      }
      if (!genres.length && (mod.genres || mod.default?.genres)) {
        const gSrc = mod.genres || mod.default.genres;
        genres =
          typeof gSrc === "function" ? await gSrc({ providerContext, signal }) : gSrc;
      }
      return { catalog: catalog || [], genres: genres || [] };
    }

    if (action === "posts") {
      const mod = loaded.posts || {};
      const fn = resolveExport(mod, ["getPosts"]);
      return typeof fn === "function"
        ? (await fn({
            filter: params.filter || "",
            page: params.page || 1,
            provider: providerValue,
            providerValue,
            signal,
            providerContext,
          })) || []
        : [];
    }

    if (action === "search") {
      const mod = loaded.posts || {};
      let fn = resolveExport(mod, ["getSearchPosts"]);
      let args: any = {
        searchQuery: params.query || "",
        page: params.page || 1,
        provider: providerValue,
        providerValue,
        signal,
        providerContext,
      };
      if (!fn) {
        fn = resolveExport(mod, ["getPosts"]);
        args = {
          filter: params.query || "",
          page: params.page || 1,
          provider: providerValue,
          providerValue,
          signal,
          providerContext,
        };
      }
      return typeof fn === "function" ? (await fn(args)) || [] : [];
    }

    if (action === "meta") {
      const mod = loaded.meta || {};
      const fn = resolveExport(mod, ["getMeta"]);
      return typeof fn === "function"
        ? (await fn({
            link: params.link || "",
            provider: providerValue,
            providerValue,
            providerContext,
            signal,
          })) || {}
        : {};
    }

    if (action === "episodes") {
      const mod = loaded.episodes || {};
      const fn = resolveExport(
        mod,
        ["getEpisodes", "getEpisodeLinks", "episodes", "episodeLinks"],
        true
      );
      const epUrl = String(params.url || "");
      let rawRes: any = [];
      if (typeof fn === "function") {
        try {
          rawRes = await fn({
            url: epUrl,
            link: epUrl,
            episodesLink: epUrl,
            provider: providerValue,
            providerValue,
            providerContext,
            signal,
          });
        } catch (objErr) {
          if (objErr instanceof TypeError) {
            rawRes = await fn(epUrl, providerContext);
          } else {
            throw objErr;
          }
        }
        if (!rawRes || (Array.isArray(rawRes) && rawRes.length === 0)) {
          try {
            const positional = await fn(epUrl, providerContext);
            if (Array.isArray(positional) && positional.length > 0) {
              rawRes = positional;
            }
          } catch {
            // ignore
          }
        }
      }
      const list = Array.isArray(rawRes)
        ? rawRes
        : rawRes?.episodes ||
          rawRes?.linkList ||
          rawRes?.links ||
          rawRes?.data ||
          rawRes?.results ||
          rawRes?.items ||
          [];
      return (Array.isArray(list) ? list : [])
        .filter((it: any) => it && typeof it === "object")
        .map((it: any, idx: number) => ({
          title:
            it.title ||
            it.name ||
            it.label ||
            it.episodeTitle ||
            `Episode ${idx + 1}`,
          link:
            it.link ||
            it.url ||
            it.episodeLink ||
            it.sourceLink ||
            it.href ||
            it.streamLink ||
            it.episodesLink ||
            "",
          episodesLink: it.episodesLink || undefined,
          directLinks: it.directLinks || undefined,
        }))
        .filter(
          (it: any) =>
            it.link || (Array.isArray(it.directLinks) && it.directLinks.length > 0)
        );
    }

    if (action === "stream") {
      const rawLink = String(params.link || "").trim();
      if (isDirectMediaUrl(rawLink) && !rawLink.toLowerCase().includes("pixeldrain")) {
        return [
          {
            server: "Direct",
            link: rawLink,
            type: rawLink.toLowerCase().includes(".m3u8") ? "m3u8" : "mp4",
          },
        ];
      }

      if (rawLink.startsWith("{")) {
        try {
          const parsed = JSON.parse(rawLink);
          const candidate = parsed?.url || parsed?.link || "";
          if (isDirectMediaUrl(candidate)) {
            return [
              {
                server: parsed?.title || parsed?.server || "Direct",
                link: String(candidate).trim(),
                type: String(candidate).toLowerCase().includes(".m3u8")
                  ? "m3u8"
                  : "mp4",
              },
            ];
          }
        } catch {
          // not direct JSON stream
        }
      }

      const mod = loaded.stream || {};
      const fn = resolveExport(mod, ["getStream"], true);
      const invokeStream = async (t: string): Promise<StreamItem[]> => {
        if (typeof fn !== "function") return [];
        try {
          const out = await fn({
            link: rawLink,
            type: t,
            isDownload: Boolean(params.isDownload),
            provider: providerValue,
            providerValue,
            signal,
            providerContext,
          });
          if (Array.isArray(out)) return out;
          if (out && typeof out === "object" && out.link) return [out];
          return [];
        } catch {
          return [];
        }
      };

      const primaryType = String(params.type || "movie");
      let streams = await invokeStream(primaryType);
      // Always try alternate media type ("series" <-> "movie") if primary returned empty!
      if (!streams.length && rawLink) {
        const altType = primaryType.toLowerCase() === "series" ? "movie" : "series";
        streams = await invokeStream(altType);
      }

      // If scraper returned host wrapper links (e.g., HubCloud/GDFlix/Pixeldrain/Gofile page), unwrap them!
      const expandedStreams: StreamItem[] = [];
      for (const s of streams) {
        if (!s || typeof s !== "object" || !s.link) continue;
        const linkStr = String(s.link).trim();
        if (isExtractableHostUrl(linkStr) && !isDirectMediaUrl(linkStr)) {
          const unwrapped = await extractDirectFromHostUrl(
            linkStr,
            s.headers || {},
            extractorHelpers
          );
          if (unwrapped.length) {
            expandedStreams.push(...unwrapped);
          } else {
            expandedStreams.push(s);
          }
        } else {
          expandedStreams.push(s);
        }
      }

      // If scraper returned nothing at all, try direct host extractor on rawLink itself!
      if (!expandedStreams.length && isExtractableHostUrl(rawLink)) {
        const directFallback = await extractDirectFromHostUrl(
          rawLink,
          {},
          extractorHelpers
        );
        expandedStreams.push(...directFallback);
      }

      return attachJarCookies(expandedStreams);
    }

    return null;
  } finally {
    clearTimeout(runTimeout);
  }
}
