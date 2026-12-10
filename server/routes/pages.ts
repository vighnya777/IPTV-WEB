import fs from "node:fs";
import path from "node:path";
import { Router, type Request, type Response } from "express";
import * as assetGuard from "../auth/assetGuard.js";

const router = Router();
const STATIC_DIR = path.resolve(process.cwd(), "static");

function renderTab(tab: string) {
  return (_req: Request, res: Response) => {
    res.render("base.html", {
      initial_tab: tab,
      js_token: assetGuard.issueJsToken(),
    });
  };
}

router.get(["/", "/home"], renderTab("home"));
router.get(["/live", "/tv"], renderTab("tv"));
router.get("/movies", renderTab("movies"));
router.get(["/history", "/bookmarks"], renderTab("history"));
router.get("/extensions", renderTab("extensions"));
router.get("/settings", renderTab("settings"));
router.get("/detail", renderTab("detail"));
router.get("/search", renderTab("search"));
router.get("/person", renderTab("person"));
router.get("/login", renderTab("login"));
router.get("/register", renderTab("register"));
router.get("/verify-email", renderTab("verify-email"));
router.get("/admin", renderTab("admin"));
router.get("/terms", renderTab("terms"));
router.get(["/policy", "/privacy"], renderTab("policy"));

router.get("/favicon.ico", (_req: Request, res: Response) => {
  const iconPath = path.join(STATIC_DIR, "img", "app-icon.png");
  if (fs.existsSync(iconPath)) {
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile(iconPath);
    return;
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    '<rect width="64" height="64" rx="16" fill="#00897b"/>' +
    '<polygon points="24,18 48,32 24,46" fill="#ffffff"/>' +
    "</svg>";
  res.setHeader("Content-Type", "image/svg+xml");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.status(200).send(svg);
});

router.get("/assets/bundle/:token.js", (req: Request, res: Response) => {
  const token = String(req.params.token || "");
  if (!assetGuard.consumeJsToken(req, token)) {
    res.status(404).end();
    return;
  }
  try {
    const jsBody = assetGuard.getProtectedJs();
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, private, max-age=0"
    );
    res.setHeader("Pragma", "no-cache");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).send(jsBody);
  } catch (err: any) {
    res.status(500).send(`// Bundle error: ${err?.message || err}`);
  }
});

export default router;
