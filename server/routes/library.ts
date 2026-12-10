import { Router, type Request, type Response } from "express";
import * as security from "../auth/security.js";
import * as database from "../core/database.js";

const router = Router();

router.get("/api/history", (req: Request, res: Response) => {
  res.json({ history: database.listWatchHistory(50, security.getOwnerKey(req)) });
});

router.post("/api/history", (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const item = database.upsertWatchHistory(data, security.getOwnerKey(req));
  res.json({ item });
});

router.delete("/api/history", (req: Request, res: Response) => {
  const rawId = req.query.id;
  const itemId = rawId !== undefined && rawId !== "" ? Number(rawId) : null;
  database.clearWatchHistory(itemId, security.getOwnerKey(req));
  res.json({ cleared: true });
});

router.get("/api/bookmarks", (req: Request, res: Response) => {
  res.json({ bookmarks: database.listBookmarks(security.getOwnerKey(req)) });
});

router.post("/api/bookmarks", (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  res.json(database.toggleBookmark(data, security.getOwnerKey(req)));
});

export default router;
