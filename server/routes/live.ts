import { Router, type Request, type Response } from "express";
import * as security from "../auth/security.js";
import * as database from "../core/database.js";
import * as m3uParser from "../core/m3uParser.js";

const router = Router();

router.get("/api/channels", async (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const force = req.query.refresh === "1";
  const groupFilter = String(req.query.group || "").trim();
  const q = String(req.query.q || "").trim().toLowerCase();

  const iptvProviders = database.listProviders("IPTV", true, owner);
  let allChannels: any[] = [];
  const errors: Array<{ provider: string; error: string }> = [];

  for (const prov of iptvProviders) {
    try {
      const chs = await m3uParser.fetchM3uChannels(
        prov.url,
        prov.name,
        prov.user_agent || "",
        force
      );
      allChannels.push(...chs);
    } catch (err: any) {
      errors.push({ provider: prov.name, error: err?.message || String(err) });
    }
  }

  const hiddenUrls = new Set(
    database.listHiddenChannels(owner).map((h) => h.url)
  );
  if (req.query.include_hidden !== "1") {
    allChannels = allChannels.filter((c) => !hiddenUrls.has(c.url));
  }
  const groups = Array.from(new Set(allChannels.map((c) => c.group))).sort();
  let filtered = allChannels;
  if (groupFilter && groupFilter !== "All") {
    filtered = filtered.filter((c) => c.group === groupFilter);
  }
  if (q) {
    filtered = filtered.filter(
      (c) =>
        String(c.name || "").toLowerCase().includes(q) ||
        String(c.group || "").toLowerCase().includes(q)
    );
  }

  res.json({
    channels: filtered.slice(0, 500),
    total: filtered.length,
    groups,
    errors,
  });
});

router.get("/api/favorites", (req: Request, res: Response) => {
  res.json({ favorites: database.listChannelFavorites(security.getOwnerKey(req)) });
});

router.post("/api/favorites", (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  res.json(database.toggleChannelFavorite(data, security.getOwnerKey(req)));
});

router.post("/api/favorites/reorder", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const urls = req.body?.urls;
  if (Array.isArray(urls)) {
    database.reorderChannelFavorites(urls.map(String), owner);
  }
  res.json({ favorites: database.listChannelFavorites(owner) });
});

router.get("/api/custom-groups", (req: Request, res: Response) => {
  res.json({ groups: database.listCustomGroups(security.getOwnerKey(req)) });
});

router.post("/api/custom-groups", (req: Request, res: Response) => {
  const owner = security.getOwnerKey(req);
  const name = String(req.body?.name || "").trim();
  if (!name) {
    res.status(400).json({ error: "Group name is required" });
    return;
  }
  const grp = database.createCustomGroup(name, owner);
  res.status(201).json({ group: grp });
});

router.delete("/api/custom-groups/:groupId", (req: Request, res: Response) => {
  const id = Number(req.params.groupId);
  res.json({ deleted: database.deleteCustomGroup(id, security.getOwnerKey(req)) });
});

router.post("/api/custom-groups/:groupId/channels", (req: Request, res: Response) => {
  const id = Number(req.params.groupId);
  const ch = req.body?.channel && typeof req.body.channel === "object" ? req.body.channel : {};
  const member = req.body?.member !== undefined ? Boolean(req.body.member) : true;
  res.json(database.setChannelInCustomGroup(id, ch, member, security.getOwnerKey(req)));
});

router.get("/api/channels/hidden", (req: Request, res: Response) => {
  res.json({ hidden: database.listHiddenChannels(security.getOwnerKey(req)) });
});

router.post("/api/channels/hidden", (req: Request, res: Response) => {
  const url = String(req.body?.url || "").trim();
  const hidden = req.body?.hidden !== undefined ? Boolean(req.body.hidden) : true;
  const name = String(req.body?.name || "").trim();
  res.json(database.setChannelHidden(url, hidden, name, security.getOwnerKey(req)));
});

export default router;
