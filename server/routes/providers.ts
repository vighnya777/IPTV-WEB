import fs from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import * as security from "../auth/security.js";
import * as database from "../core/database.js";
import * as dnsResolver from "../core/dnsResolver.js";
import * as m3uParser from "../core/m3uParser.js";
import * as vegaRunner from "../core/vegaRunner.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

router.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
    app: "IPTVMine Pro Web",
    version: "2.6.1-node",
    node_available: true,
  });
});

router.get("/api/stats", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  res.json({
    providers: database.listProviders(null, true, owner).length,
    favorites: database.listChannelFavorites(owner).length,
    history: database.listWatchHistory(100, owner).length,
    bookmarks: database.listBookmarks(owner).length,
    extensions: database.getInstalledExtensions(owner).length,
  });
});

router.all("/api/settings", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  if (req.method === "POST") {
    const data = req.body && typeof req.body === "object" ? req.body : {};
    for (const [k, v] of Object.entries(data)) {
      database.setSetting(String(k), String(v), owner);
    }
    if ("dns_mode" in data || "custom_doh_url" in data) {
      dnsResolver.clearDnsCache();
    }
  }
  res.json({ settings: database.getAllSettings(owner) });
});

router.all("/api/dns", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  if (req.method === "POST") {
    const data = req.body && typeof req.body === "object" ? req.body : {};
    if ("mode" in data) {
      database.setSetting("dns_mode", String(data.mode), owner);
    }
    if ("custom_url" in data) {
      database.setSetting("custom_doh_url", String(data.custom_url), owner);
    }
    dnsResolver.clearDnsCache();
  }
  res.json({
    mode: database.getSetting("dns_mode", "cloudflare", owner),
    custom_url: database.getSetting("custom_doh_url", "", owner),
    modes: Object.values(dnsResolver.DOH_MODES),
  });
});

router.post("/api/dns/test", async (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const mode = data.mode || database.getSetting("dns_mode", "cloudflare", owner);
  const customUrl =
    data.custom_url || database.getSetting("custom_doh_url", "", owner);
  res.json(await dnsResolver.testDns(String(mode), String(customUrl)));
});

router.get("/api/providers", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const ptype = req.query.type ? String(req.query.type) : null;
  res.json({ providers: database.listProviders(ptype, false, owner) });
});

router.post("/api/providers", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const url = String(data.url || "").trim();
  if (!url) {
    res.status(400).json({ error: "Provider URL is required" });
    return;
  }
  const name =
    String(data.name || "").trim() ||
    url.split("/").filter(Boolean).pop() ||
    "Provider";
  let ptype = String(data.type || "").trim().toUpperCase();
  if (!ptype) {
    const low = url.toLowerCase();
    if ([".m3u", ".m3u8", "playlist", "iptv"].some((ext) => low.includes(ext))) {
      ptype = "IPTV";
    } else if ([".mp4", ".mkv", ".webm", ".ts"].some((ext) => low.includes(ext))) {
      ptype = "VIDEO";
    } else {
      ptype = "VEGA";
    }
  }
  const prov = database.addProvider(
    name,
    url,
    ptype,
    String(data.user_agent || ""),
    owner
  );
  m3uParser.clearPlaylistCache();
  vegaRunner.clearApiCache();
  res.status(201).json({ provider: prov });
});

router.patch("/api/providers/:providerId", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const id = Number(req.params.providerId);
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const updated = database.updateProvider(id, data, owner);
  m3uParser.clearPlaylistCache();
  vegaRunner.clearApiCache();
  if (!updated) {
    res.status(404).json({ error: "Provider not found" });
    return;
  }
  res.json({ provider: updated });
});

router.delete("/api/providers/:providerId", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const id = Number(req.params.providerId);
  const ok = database.deleteProvider(id, owner);
  m3uParser.clearPlaylistCache();
  vegaRunner.clearApiCache();
  res.json({ deleted: ok });
});

router.post(
  "/api/providers/upload-m3u",
  upload.single("file"),
  (req: Request, res: Response) => {
    const file = req.file;
    const name = String(req.body?.name || "").trim();
    if (!file || !file.originalname) {
      res.status(400).json({ error: "Select an .m3u or .m3u8 file" });
      return;
    }
    const uploadDir = path.resolve(process.cwd(), "uploads");
    fs.mkdirSync(uploadDir, { recursive: true });
    const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_");
    const savedPath = path.join(uploadDir, safeName);
    fs.writeFileSync(savedPath, file.buffer);
    const prov = database.addProvider(
      name || safeName,
      `file://${savedPath}`,
      "IPTV",
      "",
      security.getOwnerKey(req)
    );
    m3uParser.clearPlaylistCache();
    res.status(201).json({ provider: prov });
  }
);

router.post("/api/extensions", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const value = String(data.value || "").trim();
  if (!value) {
    res.status(400).json({ error: "Extension value is required" });
    return;
  }
  const installed = data.installed !== undefined ? Boolean(data.installed) : true;
  const displayName = String(data.display_name || "").trim();
  database.setExtensionInstalled(value, installed, displayName, owner);
  vegaRunner.clearApiCache();
  res.json({ installed: database.getInstalledExtensions(owner) });
});

router.get("/api/extensions", async (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const vegaProviders = database.listProviders("VEGA", true, owner);
  let selectedUrl =
    String(req.query.provider_url || "").trim() ||
    database.getSetting("selected_vega_provider", "", owner);
  if (!selectedUrl && vegaProviders.length) {
    selectedUrl = vegaProviders[0].url;
  }

  const installedSet = new Set(database.getInstalledExtensions(owner));
  let manifest: any[] = [];
  let error: string | null = null;
  if (selectedUrl) {
    try {
      const rawManifest = await vegaRunner.fetchManifest(
        selectedUrl,
        req.query.refresh === "1"
      );
      manifest = rawManifest.map((item) => ({
        ...item,
        installed: installedSet.has(item.value),
      }));
    } catch (err: any) {
      error = err?.message || String(err);
    }
  }

  res.json({
    provider_url: selectedUrl,
    providers: vegaProviders,
    installed_values: Array.from(installedSet),
    extensions: manifest,
    error,
  });
});

router.get("/api/backup/export", (req: Request, res: Response) => {
  res.json(database.exportBackup(security.getOwnerKey(req)));
});

router.post("/api/backup/import", (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const counts = database.importBackup(data, security.getOwnerKey(req));
  m3uParser.clearPlaylistCache();
  vegaRunner.clearApiCache();
  res.json({ imported: counts });
});

export default router;
