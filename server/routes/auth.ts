import { Router, type Request, type Response } from "express";
import * as visitorTracker from "../analytics/visitorTracker.js";
import * as otpService from "../auth/otpService.js";
import * as security from "../auth/security.js";
import * as database from "../core/database.js";

const router = Router();
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

router.get("/api/auth/me", (req: Request, res: Response) => {
  const user = security.getCurrentUser(req);
  res.json({ user: security.serializeUser(req, user) });
});

router.post("/api/auth/register", async (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const name = String(data.name || "").trim();
  const email = String(data.email || "").trim().toLowerCase();
  const password = String(data.password || "");

  if (name.length < 2) {
    res
      .status(400)
      .json({ error: "Please enter your full name (at least 2 characters)." });
    return;
  }
  if (!EMAIL_RE.test(email)) {
    res.status(400).json({ error: "Please enter a valid email address." });
    return;
  }
  if (password.length < 6) {
    res.status(400).json({ error: "Password must be at least 6 characters." });
    return;
  }

  const existing = database.getUserByEmail(email);
  if (existing) {
    if (existing.is_verified) {
      res.status(409).json({
        error: "An account with this email already exists. Please log in.",
      });
      return;
    }
    database.updateUserFields(existing.id, {
      name,
      password_hash: security.hashPassword(password),
    });
  } else {
    database.createUser(name, email, security.hashPassword(password), "user", 0);
  }

  const ip = security.getClientIp(req);
  const otpRes = await otpService.sendOtpEmail(email, "verify_email", name);
  database.addAuditLog(
    email,
    "USER_REGISTER",
    email,
    ip,
    `OTP delivered=${otpRes.delivered}`
  );

  res.status(201).json({
    registered: true,
    needs_verification: true,
    email,
    otp_delivered: otpRes.delivered,
    otp_warning: otpRes.delivered ? "" : otpRes.error,
  });
});

router.post("/api/auth/verify-otp", async (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const email = String(data.email || "").trim().toLowerCase();
  const code = String(data.otp || data.code || "").trim();
  if (!email || !code) {
    res.status(400).json({ error: "Email and 6-digit OTP are required." });
    return;
  }

  const [ok, msg] = database.verifyOtpRecord(
    email,
    "verify_email",
    security.hashOtp(code)
  );
  const ip = security.getClientIp(req);
  if (!ok) {
    database.addAuditLog(email, "VERIFY_OTP_FAILED", email, ip, msg);
    res.status(400).json({ error: msg });
    return;
  }

  const user = database.getUserByEmail(email);
  if (!user) {
    res.status(404).json({ error: "Account not found." });
    return;
  }

  const geo = await visitorTracker.lookupIpGeo(ip);
  const loc = visitorTracker.formatLocation(geo);
  const updated = database.updateUserFields(user.id, {
    is_verified: 1,
    last_ip: ip,
    last_location: loc,
    last_login_at: Date.now() / 1000,
  });

  req.sessionData.user_id = user.id;
  req.sessionData.user_email = user.email;
  delete req.sessionData.admin_otp_verified_at;
  req.saveSession();
  database.addAuditLog(email, "EMAIL_VERIFIED", email, ip, `Location: ${loc}`);

  res.json({ verified: true, user: security.serializeUser(req, updated) });
});

router.post("/api/auth/resend-otp", async (req: Request, res: Response) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const user = database.getUserByEmail(email);
  if (!user) {
    res.status(404).json({ error: "No account found with that email." });
    return;
  }
  if (user.is_verified) {
    res
      .status(400)
      .json({ error: "This email is already verified. Please log in." });
    return;
  }

  const otpRes = await otpService.sendOtpEmail(email, "verify_email", user.name);
  database.addAuditLog(
    email,
    "OTP_RESENT",
    email,
    security.getClientIp(req),
    `delivered=${otpRes.delivered}`
  );
  res.json({
    sent: true,
    otp_delivered: otpRes.delivered,
    otp_warning: otpRes.delivered ? "" : otpRes.error,
  });
});

router.post("/api/auth/login", async (req: Request, res: Response) => {
  const data = req.body && typeof req.body === "object" ? req.body : {};
  const email = String(data.email || "").trim().toLowerCase();
  const password = String(data.password || "");
  const ip = security.getClientIp(req);

  const user = database.getUserByEmail(email);
  if (!user || !security.verifyPassword(user.password_hash, password)) {
    database.addAuditLog(email, "LOGIN_FAILED", email, ip, "Invalid credentials");
    res.status(401).json({ error: "Invalid email or password." });
    return;
  }
  if (!user.is_active) {
    database.addAuditLog(email, "LOGIN_BLOCKED", email, ip, "Account suspended");
    res
      .status(403)
      .json({ error: "This account has been suspended by an administrator." });
    return;
  }
  if (!user.is_verified) {
    const otpRes = await otpService.sendOtpEmail(email, "verify_email", user.name);
    res.status(403).json({
      error: "Email not verified yet. A new OTP has been sent to your email.",
      needs_verification: true,
      email,
      otp_delivered: otpRes.delivered,
    });
    return;
  }

  const geo = await visitorTracker.lookupIpGeo(ip);
  const loc = visitorTracker.formatLocation(geo);
  const updated = database.updateUserFields(user.id, {
    last_ip: ip,
    last_location: loc,
    last_login_at: Date.now() / 1000,
  });

  req.sessionData.user_id = user.id;
  req.sessionData.user_email = user.email;
  delete req.sessionData.admin_otp_verified_at;
  req.saveSession();
  database.addAuditLog(email, "USER_LOGIN", email, ip, `Location: ${loc}`);

  res.json({ logged_in: true, user: security.serializeUser(req, updated) });
});

router.post("/api/auth/logout", (req: Request, res: Response) => {
  const email = req.sessionData?.user_email || "";
  if (email) {
    database.addAuditLog(
      email,
      "USER_LOGOUT",
      email,
      security.getClientIp(req),
      ""
    );
  }
  req.clearSession();
  res.json({ logged_out: true });
});

export default router;
