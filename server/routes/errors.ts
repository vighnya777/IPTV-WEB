import type { NextFunction, Request, Response } from "express";

export const ERROR_SPECS: Record<number, Record<string, any>> = {
  400: {
    code: 400,
    badge: "Bad Request",
    title: "That Request Didn't Tune In",
    message:
      "The server could not understand the request because of invalid syntax or missing parameters.",
    hint: "Check the URL or go back and try the action again.",
    theme: "amber",
    icon: "alert",
    primary_label: "Back to Home",
    primary_href: "/",
    secondary_action: "back",
    secondary_label: "Go Back",
  },
  401: {
    code: 401,
    badge: "Authentication Required",
    title: "Sign In to Continue",
    message:
      "Your session has expired or this page requires an authenticated IPTVMine Pro account.",
    hint: "Sign in with your verified account to access this section.",
    theme: "cyan",
    icon: "key",
    primary_label: "Sign In",
    primary_href: "/login",
    secondary_action: "home",
    secondary_label: "Back to Home",
  },
  403: {
    code: 403,
    badge: "Access Restricted",
    title: "This Channel Is Locked",
    message:
      "You do not have permission to view this page or perform this action.",
    hint: "If you think this is a mistake, sign in with an authorized account or contact the site administrator.",
    theme: "rose",
    icon: "shield",
    primary_label: "Back to Home",
    primary_href: "/",
    secondary_action: "login",
    secondary_label: "Switch Account",
  },
  404: {
    code: 404,
    badge: "Signal Lost",
    title: "Page Not Found",
    message:
      "The page, stream, or route you are looking for does not exist or may have been moved.",
    hint: "Double-check the address or jump back to Live TV and Movies below.",
    theme: "indigo",
    icon: "signal",
    primary_label: "Back to Home",
    primary_href: "/",
    secondary_action: "back",
    secondary_label: "Go Back",
  },
  429: {
    code: 429,
    badge: "Rate Limited",
    title: "Too Many Requests",
    message:
      "You have sent too many requests in a short window. Pause for a moment before trying again.",
    hint: "Waiting a few seconds usually clears this automatically.",
    theme: "amber",
    icon: "clock",
    primary_label: "Try Again",
    primary_href: "reload",
    secondary_action: "home",
    secondary_label: "Back to Home",
  },
  500: {
    code: 500,
    badge: "Broadcast Interrupted",
    title: "Internal Server Error",
    message:
      "Something unexpected happened on our server while handling your request.",
    hint: "Try reloading the page in a few seconds. If it keeps happening, return to Home.",
    theme: "crimson",
    icon: "server",
    primary_label: "Reload Page",
    primary_href: "reload",
    secondary_action: "home",
    secondary_label: "Back to Home",
  },
  502: {
    code: 502,
    badge: "Upstream Error",
    title: "Bad Gateway",
    message:
      "An upstream media or provider server returned an invalid response.",
    hint: "This is usually temporary. Reload the page or try another source.",
    theme: "teal",
    icon: "server",
    primary_label: "Reload Page",
    primary_href: "reload",
    secondary_action: "home",
    secondary_label: "Back to Home",
  },
  503: {
    code: 503,
    badge: "Service Unavailable",
    title: "Temporarily Offline",
    message:
      "The server is currently overloaded or undergoing brief maintenance.",
    hint: "Give it a moment and reload the page.",
    theme: "teal",
    icon: "server",
    primary_label: "Reload Page",
    primary_href: "reload",
    secondary_action: "home",
    secondary_label: "Back to Home",
  },
};

function wantsJson(req: Request): boolean {
  if (req.path.startsWith("/api/")) return true;
  const accept = String(req.headers.accept || "");
  return accept.includes("application/json") && !accept.includes("text/html");
}

export function renderError(req: Request, res: Response, code: number): void {
  const spec = ERROR_SPECS[code] || ERROR_SPECS[500];
  if (wantsJson(req)) {
    res.status(code).json({
      error: spec.title,
      message: spec.message,
      status: code,
    });
    return;
  }
  let displayPath = req.path || "/";
  if (displayPath.startsWith("/assets/bundle/")) {
    displayPath = "/assets/protected";
  }
  res.status(code).render("pages/errors/error.html", {
    err: spec,
    request_path: displayPath,
  });
}

export function notFoundHandler(req: Request, res: Response): void {
  renderError(req, res, 404);
}

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const code = Number(err?.status || err?.statusCode || 500);
  if (code >= 500) {
    console.error("[Express Error]", err);
  }
  renderError(req, res, ERROR_SPECS[code] ? code : 500);
}
