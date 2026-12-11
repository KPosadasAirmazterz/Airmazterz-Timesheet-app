import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { adminWeek } from "./admin.js";
import { handleAgentCommand } from "./agent.js";
import { adminActor } from "./audit.js";
import { bearerToken, changeAdminPassword, login, readSession, revokeSession } from "./auth.js";
import { loginClient, portalWeek, readClientSession, revokeClientSession } from "./portal.js";
import {
  activityFeed,
  assignProjectFromBody,
  companiesPage,
  createCompanyFromBody,
  outNow,
  readScope,
  setCompanyOwnerFromBody,
  setProjectBillRateFromBody,
  setProjectOwnerFromBody,
  updateCompanyFromBody,
} from "./dashboard.js";
import {
  adminInvoice,
  clientInvoice,
  clientInvoices,
  confirmPayment,
  generateDraftInvoices,
  markInvoiceReady,
  sendInvoice,
  submitPayment,
} from "./invoices.js";
import { clock, submitTimesheet, weekPayload } from "./timesheet.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
  res.setHeader("Permissions-Policy", "geolocation=(self), camera=(), microphone=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ].join("; "),
  );
  if (req.secure) {
    res.setHeader("Strict-Transport-Security", "max-age=63072000; includeSubDomains");
  }
  next();
}

function originAllowed(req, origin, allowedOrigins) {
  if (allowedOrigins.length > 0) return allowedOrigins.includes(origin);
  return origin === `${req.protocol}://${req.get("host")}`;
}

export function createApp(db, options = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", options.trustProxy ? 1 : false);
  const allowedOrigins = options.allowedOrigins || [];

  app.use(securityHeaders);
  app.use(express.json({ limit: "32kb" }));

  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const origin = req.get("origin");
    if (origin) {
      if (!originAllowed(req, origin, allowedOrigins)) {
        return res.status(403).json({ error: "Origin not allowed." });
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader("Access-Control-Max-Age", "600");
      if (req.method === "OPTIONS") return res.status(204).end();
    }
    next();
  });

  function asyncRoute(handler) {
    return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
  }

  function requireSession(req, res, next) {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: "Login required." });
    const result = readSession(db, token);
    if (result.error) return res.status(401).json({ error: result.error });
    req.employee = result.employee;
    req.sessionId = result.sessionId;
    next();
  }

  function requireAdmin(req, res, next) {
    requireSession(req, res, () => {
      if (req.employee.role !== "admin") {
        return res.status(403).json({ error: "Administrator login required." });
      }
      next();
    });
  }

  // Client tokens live in client_sessions. requireSession never sees them,
  // so crew and admin routes reject a client the same way they reject a stranger.
  function requireClient(req, res, next) {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: "Login required." });
    const result = readClientSession(db, token);
    if (result.error) return res.status(401).json({ error: result.error });
    req.client = result.client;
    req.sessionId = result.sessionId;
    next();
  }

  app.post(
    "/api/login",
    asyncRoute(async (req, res) => {
      const result = await login(db, req, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.post("/api/logout", requireSession, (req, res) => {
    revokeSession(db, req.sessionId);
    res.json({ ok: true });
  });

  app.get("/api/me", requireSession, (req, res) => {
    res.json(req.employee);
  });

  app.get("/api/projects", requireSession, (req, res) => {
    const projects = db
      .prepare("SELECT id, name FROM projects WHERE active = 1 ORDER BY name COLLATE NOCASE")
      .all();
    res.json({ projects });
  });

  app.get("/api/week", requireSession, (req, res, next) => {
    try {
      const weekEnding = typeof req.query.weekEnding === "string" && req.query.weekEnding ? req.query.weekEnding : undefined;
      const projectId = typeof req.query.projectId === "string" && req.query.projectId ? req.query.projectId : undefined;
      res.json(weekPayload(db, req.employee.id, { weekEnding, projectId }));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/clock", requireSession, (req, res, next) => {
    try {
      const punch = clock(db, req.employee, req.body);
      let week = null;
      const weekEnding = typeof req.body?.weekEnding === "string" ? req.body.weekEnding : undefined;
      const requestedProject =
        typeof req.body?.projectId === "string" && req.body.projectId ? req.body.projectId : punch.projectId;
      try {
        week = weekPayload(db, req.employee.id, { weekEnding, projectId: requestedProject });
      } catch {
        week = null;
      }
      res.json({ punch, week });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/timesheets", requireSession, (req, res, next) => {
    try {
      res.status(201).json(submitTimesheet(db, req.employee, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/agent/commands",
    asyncRoute(async (req, res) => {
      const result = await handleAgentCommand(db, req);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.get("/api/admin/week", requireAdmin, (req, res, next) => {
    try {
      const weekEnding = typeof req.query.weekEnding === "string" && req.query.weekEnding ? req.query.weekEnding : undefined;
      res.json(adminWeek(db, weekEnding));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/out", requireAdmin, (req, res, next) => {
    try {
      res.json(outNow(db, { scope: readScope(req), viewerId: req.employee.id }));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/companies", requireAdmin, (req, res, next) => {
    try {
      res.json(companiesPage(db, { scope: readScope(req), viewerId: req.employee.id }));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies", requireAdmin, (req, res, next) => {
    try {
      res.status(201).json(createCompanyFromBody(db, req.employee, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies/:id/owner", requireAdmin, (req, res, next) => {
    try {
      res.json(setCompanyOwnerFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies/:id", requireAdmin, (req, res, next) => {
    try {
      res.json(updateCompanyFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/projects/:id/company", requireAdmin, (req, res, next) => {
    try {
      res.json(assignProjectFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/projects/:id/owner", requireAdmin, (req, res, next) => {
    try {
      res.json(setProjectOwnerFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/projects/:id/bill-rate", requireAdmin, (req, res, next) => {
    try {
      res.json(setProjectBillRateFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/invoices/generate", requireAdmin, (req, res, next) => {
    try {
      res.status(201).json(generateDraftInvoices(db, req.body, adminActor(req.employee)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/invoices/:id", requireAdmin, (req, res, next) => {
    try {
      res.json(adminInvoice(db, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/invoices/:id/ready", requireAdmin, (req, res, next) => {
    try {
      res.json(markInvoiceReady(db, req.params.id, adminActor(req.employee)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/invoices/:id/send", requireAdmin, (req, res, next) => {
    try {
      res.json(sendInvoice(db, req.params.id, adminActor(req.employee)));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/invoices/:id/confirm", requireAdmin, (req, res, next) => {
    try {
      res.json(confirmPayment(db, req.params.id, adminActor(req.employee)));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/activity", requireAdmin, (req, res, next) => {
    try {
      const limit = typeof req.query.limit === "string" ? req.query.limit : undefined;
      res.json(activityFeed(db, limit));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin/password",
    requireAdmin,
    asyncRoute(async (req, res) => {
      const result = await changeAdminPassword(db, req, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.post(
    "/api/portal/login",
    asyncRoute(async (req, res) => {
      const result = await loginClient(db, req, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.post("/api/portal/logout", requireClient, (req, res) => {
    revokeClientSession(db, req.sessionId);
    res.json({ ok: true });
  });

  app.get("/api/portal/me", requireClient, (req, res) => {
    const client = req.client;
    res.json({
      id: client.id,
      username: client.username,
      name: client.name,
      company: { id: client.companyId, name: client.companyName },
    });
  });

  app.get("/api/portal/week", requireClient, (req, res, next) => {
    try {
      const weekEnding =
        typeof req.query.weekEnding === "string" && req.query.weekEnding ? req.query.weekEnding : undefined;
      res.json(portalWeek(db, req.client.companyId, weekEnding));
    } catch (error) {
      next(error);
    }
  });

  // Company comes from the client session. A company id on the request is ignored.
  app.get("/api/portal/invoices", requireClient, (req, res, next) => {
    try {
      res.json(clientInvoices(db, req.client.companyId));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/portal/invoices/:id", requireClient, (req, res, next) => {
    try {
      res.json(clientInvoice(db, req.client.companyId, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/portal/invoices/:id/pay", requireClient, (req, res, next) => {
    try {
      res.status(201).json(submitPayment(db, req.client.companyId, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  // The session token lives in sessionStorage, so a normal navigation cannot
  // prove who is asking. This shell has no crew or company data. The page
  // script sends anyone who is not an admin back to /, and every /api/admin
  // route rejects a missing or non-admin session.
  app.get("/admin", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "dashboard.html"));
  });

  // Same as /admin: the shell has no company data. The script loads the week
  // with the client session, and the company id comes from that session.
  app.get("/portal", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "portal.html"));
  });

  app.get("/admin/invoices/:id", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "invoice.html"));
  });

  app.get("/portal/invoices/:id", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "invoice.html"));
  });

  app.use(
    express.static(publicDir, {
      index: "index.html",
      dotfiles: "ignore",
      setHeaders(res) {
        res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );

  app.use((error, _req, res, _next) => {
    if (error?.type === "entity.parse.failed") {
      return res.status(400).json({ error: "Invalid request." });
    }
    if (error?.status === 413) {
      return res.status(413).json({ error: "Request is too large." });
    }
    if (error?.status && error.status >= 400 && error.status < 500) {
      const body = { error: error.message };
      if (Array.isArray(error.issues) && error.issues.length) body.issues = error.issues;
      return res.status(error.status).json(body);
    }
    console.error(error);
    return res.status(500).json({ error: "Something went wrong." });
  });

  return app;
}
