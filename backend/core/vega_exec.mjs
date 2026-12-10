#!/usr/bin/env node
/**
 * Standalone Vega extension executor for the Python Flask backend.
 * Reads a JSON request from stdin:
 *   { action, files: { "catalog.js": "...", ... }, args: [...], baseUrls: {...} }
 * Writes a JSON response to stdout:
 *   { ok: true, result: ... } or { ok: false, error: "..." }
 */
import vm from "node:vm";
import crypto from "node:crypto";
import { Buffer } from "node:buffer";

let cheerioMod = null;
try {
  cheerioMod = await import("cheerio");
} catch {
  cheerioMod = null;
}

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function createAxiosShim() {
  async function request(configOrUrl, maybeConfig = {}) {
    const cfg =
      typeof configOrUrl === "string"
        ? { ...maybeConfig, url: configOrUrl }
        : { ...(configOrUrl || {}) };
    const method = String(cfg.method || "GET").toUpperCase();
    const headers = { "User-Agent": CHROME_UA, ...(cfg.headers || {}) };
    const fetchOpts = {
      method,
      headers,
      redirect: cfg.maxRedirects === 0 ? "manual" : "follow",
    };
    if (cfg.data !== undefined && method !== "GET" && method !== "HEAD") {
      if (typeof cfg.data === "string" || Buffer.isBuffer(cfg.data)) {
        fetchOpts.body = cfg.data;
      } else {
        fetchOpts.body = JSON.stringify(cfg.data);
        if (!headers["Content-Type"] && !headers["content-type"]) {
          headers["Content-Type"] = "application/json";
        }
      }
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Number(cfg.timeout || 15000));
    try {
      const resp = await fetch(cfg.url, { ...fetchOpts, signal: ctrl.signal });
      const raw = await resp.text();
      let data = raw;
      if (cfg.responseType !== "text") {
        try {
          data = JSON.parse(raw);
        } catch {
          data = raw;
        }
      }
      const outHeaders = {};
      resp.headers.forEach((v, k) => {
        outHeaders[k.toLowerCase()] = v;
      });
      return {
        status: resp.status,
        statusText: resp.statusText,
        headers: outHeaders,
        data,
        request: { res: { responseUrl: resp.url || cfg.url } },
      };
    } finally {
      clearTimeout(timer);
    }
  }
  const axios = (cfg, extra) => request(cfg, extra);
  axios.request = request;
  axios.get = (url, cfg = {}) => request({ ...cfg, url, method: "GET" });
  axios.post = (url, data, cfg = {}) => request({ ...cfg, url, data, method: "POST" });
  axios.head = (url, cfg = {}) => request({ ...cfg, url, method: "HEAD" });
  axios.create = (defaults = {}) => {
    const inst = (cfg) => request({ ...defaults, ...(cfg || {}) });
    inst.get = (u, c = {}) => request({ ...defaults, ...c, url: u, method: "GET" });
    inst.post = (u, d, c = {}) => request({ ...defaults, ...c, url: u, data: d, method: "POST" });
    return inst;
  };
  return axios;
}

function buildProviderContext(baseUrls = {}) {
  const axios = createAxiosShim();
  return {
    axios,
    cheerio: cheerioMod,
    getBaseUrl: async (key) => {
      const val = baseUrls?.[key];
      if (!val) return "";
      return typeof val === "string" ? val : val?.url || "";
    },
    commonHeaders: {
      "User-Agent": CHROME_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    extractors: {
      hubcloudExtracter: async () => [],
      gofileExtracter: async () => [],
      superVideoExtractor: async () => "",
      gdFlixExtracter: async () => [],
    },
  };
}

function evalModule(code, providerContext) {
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (name) => {
      if (name === "axios") return providerContext.axios;
      if (name === "cheerio") return cheerioMod;
      if (name === "crypto") return crypto;
      return {};
    },
    fetch,
    URL,
    URLSearchParams,
    Buffer,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    AbortController,
  };
  vm.runInNewContext(String(code || ""), sandbox, { timeout: 10000 });
  return mod.exports;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
  const { action, code, args = [], baseUrls = {} } = payload;
  const ctx = buildProviderContext(baseUrls);
  const exported = evalModule(code, ctx);
  const ctrl = new AbortController();

  let result = null;
  if (action === "catalog") {
    result = {
      catalog: exported.catalog || exported.default?.catalog || [],
      genres: exported.genres || exported.default?.genres || [],
    };
  } else if (action === "posts") {
    const fn = exported.getPosts || exported.default?.getPosts;
    result = fn
      ? await fn({ filter: args[0] || "", page: args[1] || 1, providerValue: args[2] || "", signal: ctrl.signal, providerContext: ctx })
      : [];
  } else if (action === "search") {
    const fn = exported.getSearchPosts || exported.default?.getSearchPosts;
    result = fn
      ? await fn({ searchQuery: args[0] || "", page: args[1] || 1, providerValue: args[2] || "", signal: ctrl.signal, providerContext: ctx })
      : [];
  } else if (action === "meta") {
    const fn = exported.getMeta || exported.default?.getMeta;
    result = fn ? await fn({ link: args[0] || "", provider: args[1] || "", providerContext: ctx }) : {};
  } else if (action === "episodes") {
    const fn = exported.getEpisodes || exported.default?.getEpisodes;
    result = fn ? await fn({ url: args[0] || "", providerContext: ctx }) : [];
  } else if (action === "stream") {
    const fn = exported.getStream || exported.default?.getStream;
    result = fn
      ? await fn({ link: args[0] || "", type: args[1] || "movie", signal: ctrl.signal, providerContext: ctx })
      : [];
  }

  process.stdout.write(JSON.stringify({ ok: true, result }));
}

main().catch((err) => {
  process.stdout.write(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(0);
});
