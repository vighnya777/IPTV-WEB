import path from "node:path";
import cookieParser from "cookie-parser";
import express from "express";
import nunjucks from "nunjucks";
import * as visitorTracker from "./server/analytics/visitorTracker.js";
import * as security from "./server/auth/security.js";
import * as database from "./server/core/database.js";
import adminRoutes from "./server/routes/admin.js";
import authRoutes from "./server/routes/auth.js";
import { errorHandler, notFoundHandler } from "./server/routes/errors.js";
import libraryRoutes from "./server/routes/library.js";
import liveRoutes from "./server/routes/live.js";
import mediaRoutes from "./server/routes/media.js";
import moviesRoutes from "./server/routes/movies.js";
import pagesRoutes from "./server/routes/pages.js";
import providersRoutes from "./server/routes/providers.js";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";

database.initDb();
security.ensureDefaultAdmin();

app.set("trust proxy", 1);
app.disable("x-powered-by");

const templatesDir = path.resolve(process.cwd(), "templates");
const njkEnv = nunjucks.configure(templatesDir, {
  autoescape: true,
  express: app,
  noCache: process.env.NODE_ENV !== "production",
});

njkEnv.addFilter("tojson", (val: any) => {
  return new nunjucks.runtime.SafeString(JSON.stringify(val ?? null));
});

app.use(cookieParser());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(security.sessionMiddleware);

app.use(
  "/static",
  express.static(path.resolve(process.cwd(), "static"), {
    maxAge: "1h",
  })
);
app.use(
  "/assets/aistudio",
  express.static(path.resolve(process.cwd(), "public", "assets", "aistudio"))
);

// Async visitor analytics + per-user API no-store cache protection
app.use((req, res, next) => {
  visitorTracker.recordVisitAsync(req);
  if (
    req.path.startsWith("/api/") &&
    !req.path.startsWith("/api/proxy") &&
    !req.path.startsWith("/api/zip/stream") &&
    !req.path.startsWith("/api/download")
  ) {
    res.setHeader(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, private, max-age=0"
    );
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Vary", "Cookie, X-Client-Id");
  }
  next();
});

app.use(pagesRoutes);
app.use(providersRoutes);
app.use(liveRoutes);
app.use(moviesRoutes);
app.use(libraryRoutes);
app.use(mediaRoutes);
app.use(authRoutes);
app.use(adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

app.listen(PORT, HOST, () => {
  console.log(`IPTVMine Pro Web Server listening on http://${HOST}:${PORT}`);
});
