import { Router, type Request, type Response } from "express";
import * as otpService from "../auth/otpService.js";
import * as security from "../auth/security.js";
import * as database from "../core/database.js";

const router = Router();

router.post("/api/admin/request-otp", async (req: Request, res: Response) => {
  const user = security.getCurrentUser(req);
  if (!security.isDefaultAdminUser(user) || !user) {
    res.status(403).json({
      error:
        "Only the default administrator account can access the Admin Dashboard.",
    });
    return;
  }

  const ip = security.getClientIp(req);
  const otpRes = await otpService.sendOtpEmail(
    security.DEFAULT_ADMIN_EMAIL,
    "admin_login",
    user.name
  );
  database.addAuditLog(
    user.email,
    "ADMIN_OTP_REQUESTED",
    user.email,
    ip,
    `delivered=${otpRes.delivered}`
  );
  res.json({
    sent: true,
    email: security.DEFAULT_ADMIN_EMAIL,
    otp_delivered: otpRes.delivered,
    otp_warning: otpRes.delivered ? "" : otpRes.error,
  });
});

router.post("/api/admin/verify-otp", (req: Request, res: Response) => {
  const user = security.getCurrentUser(req);
  if (!security.isDefaultAdminUser(user) || !user) {
    res.status(403).json({ error: "Admin access required." });
    return;
  }

  const code = String(req.body?.otp || req.body?.code || "").trim();
  if (!code) {
    res.status(400).json({ error: "Enter the 6-digit Admin OTP." });
    return;
  }

  const [ok, msg] = database.verifyOtpRecord(
    security.DEFAULT_ADMIN_EMAIL,
    "admin_login",
    security.hashOtp(code)
  );
  const ip = security.getClientIp(req);
  if (!ok) {
    database.addAuditLog(user.email, "ADMIN_OTP_FAILED", user.email, ip, msg);
    res.status(400).json({ error: msg });
    return;
  }

  req.sessionData.admin_otp_verified_at = Date.now() / 1000;
  req.saveSession();
  database.addAuditLog(
    user.email,
    "ADMIN_LOGIN_VERIFIED",
    user.email,
    ip,
    "Admin dashboard unlocked"
  );
  res.json({ verified: true, user: security.serializeUser(req, user) });
});

router.get(
  "/api/admin/overview",
  security.requireAdminOtp,
  (_req: Request, res: Response) => {
    const stats = database.getAdminOverviewStats();
    stats.active_providers = database.listProviders(null, true).length;
    stats.installed_extensions = database.getInstalledExtensions().length;
    res.json({ stats, admin_email: security.DEFAULT_ADMIN_EMAIL });
  }
);

router.get(
  "/api/admin/users",
  security.requireAdminOtp,
  (req: Request, res: Response) => {
    const q = String(req.query.q || "").trim();
    res.json({ users: database.listUsers(q) });
  }
);

router.patch(
  "/api/admin/users/:userId",
  security.requireAdminOtp,
  (req: Request, res: Response) => {
    const actor = security.getCurrentUser(req);
    const userId = Number(req.params.userId);
    const target = database.getUserById(userId);
    if (!target) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const isPrimaryAdmin =
      target.email.toLowerCase() === security.DEFAULT_ADMIN_EMAIL;
    const ip = security.getClientIp(req);
    const data = req.body && typeof req.body === "object" ? req.body : {};
    const updates: Record<string, any> = {};

    if ("is_active" in data) {
      if (isPrimaryAdmin && !data.is_active) {
        res
          .status(400)
          .json({ error: "Cannot suspend the default administrator account." });
        return;
      }
      updates.is_active = data.is_active ? 1 : 0;
    }
    if ("is_verified" in data) {
      updates.is_verified = data.is_verified ? 1 : 0;
    }
    if ("role" in data && (data.role === "user" || data.role === "admin")) {
      if (isPrimaryAdmin && data.role !== "admin") {
        res
          .status(400)
          .json({ error: "Cannot demote the default administrator account." });
        return;
      }
      updates.role = data.role;
    }

    const updated = database.updateUserFields(userId, updates);
    database.addAuditLog(
      actor?.email || "",
      "ADMIN_UPDATE_USER",
      target.email,
      ip,
      JSON.stringify(updates)
    );
    res.json({ user: security.serializeUser(req, updated) });
  }
);

router.delete(
  "/api/admin/users/:userId",
  security.requireAdminOtp,
  (req: Request, res: Response) => {
    const actor = security.getCurrentUser(req);
    const userId = Number(req.params.userId);
    const target = database.getUserById(userId);
    if (!target) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    if (target.email.toLowerCase() === security.DEFAULT_ADMIN_EMAIL) {
      res
        .status(400)
        .json({ error: "Cannot delete the default administrator account." });
      return;
    }
    const ok = database.deleteUser(userId);
    database.addAuditLog(
      actor?.email || "",
      "ADMIN_DELETE_USER",
      target.email,
      security.getClientIp(req),
      `user_id=${userId}`
    );
    res.json({ deleted: ok });
  }
);

router.get(
  "/api/admin/logs",
  security.requireAdminOtp,
  (req: Request, res: Response) => {
    const q = String(req.query.q || "").trim();
    res.json({ logs: database.listVisitorLogs(q, 250) });
  }
);

router.delete(
  "/api/admin/logs",
  security.requireAdminOtp,
  (req: Request, res: Response) => {
    const actor = security.getCurrentUser(req);
    database.clearVisitorLogs();
    database.addAuditLog(
      actor?.email || "",
      "ADMIN_CLEAR_VISITOR_LOGS",
      "visitor_logs",
      security.getClientIp(req),
      ""
    );
    res.json({ cleared: true });
  }
);

router.get(
  "/api/admin/audit",
  security.requireAdminOtp,
  (_req: Request, res: Response) => {
    res.json({ audit: database.listAuditLogs(200) });
  }
);

export default router;
