import { createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { adminWeek } from "./admin.js";
import { handleAgentCommand } from "./agent.js";
import { bearerToken, changeAdminPassword, login, readSession, revokeSession } from "./auth.js";
import {
  activityFeed,
  assignProjectFromBody,
  companiesPage,
  createCompanyFromBody,
  outNow,
  readScope,
  setCompanyOwnerFromBody,
  setProjectOwnerFromBody,
  updateCompanyFromBody,
} from "./dashboard.js";
import { listWorkerDocuments, readWorkerDocument, saveWorkerDocument, uploadByteLimit } from "./documents.js";
import { addWorkerNote, createRosterWorker, rosterPage, workerProfile } from "./roster.js";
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
  const uploadDir = options.uploadDir;
  const maxUploadBytes = uploadByteLimit(options.maxUploadBytes);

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

  function requireCrew(req, res, next) {
    requireSession(req, res, () => {
      if (req.employee.role !== "employee") {
        return res.status(403).json({ error: "Worker login required." });
      }
      next();
    });
  }

  function requireUploadDir() {
    if (uploadDir) return;
    const error = new Error("Uploads are not configured.");
    error.status = 500;
    throw error;
  }

  function sendStoredFile(res, file) {
    res.setHeader("Content-Type", file.contentType);
    res.setHeader("Content-Disposition", file.disposition);
    res.setHeader("Content-Length", String(file.size));
    const stream = createReadStream(file.path);
    stream.on("error", () => {
      if (!res.headersSent) res.status(404).json({ error: "File not found." });
      else res.destroy();
    });
    stream.pipe(res);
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

  app.get("/api/documents", requireCrew, (req, res, next) => {
    try {
      res.json({ documents: listWorkerDocuments(db, req.employee.id) });
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/documents",
    requireCrew,
    asyncRoute(async (req, res) => {
      requireUploadDir();
      const saved = await saveWorkerDocument(db, {
        uploadDir,
        employee: req.employee,
        req,
        maxBytes: maxUploadBytes,
      });
      res.status(201).json(saved);
    }),
  );

  app.get(
    "/api/documents/:id",
    requireCrew,
    asyncRoute(async (req, res) => {
      requireUploadDir();
      const file = await readWorkerDocument(db, uploadDir, req.employee.id, req.params.id);
      sendStoredFile(res, file);
    }),
  );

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

  app.get("/api/admin/roster", requireAdmin, (req, res, next) => {
    try {
      res.json(rosterPage(db));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin/employees",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.status(201).json(await createRosterWorker(db, req.employee, req.body));
    }),
  );

  app.get("/api/admin/employees/:id", requireAdmin, (req, res, next) => {
    try {
      res.json(workerProfile(db, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/notes", requireAdmin, (req, res, next) => {
    try {
      res.status(201).json(addWorkerNote(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.get(
    "/api/admin/employees/:id/documents/:documentId",
    requireAdmin,
    asyncRoute(async (req, res) => {
      requireUploadDir();
      const file = await readWorkerDocument(db, uploadDir, req.params.id, req.params.documentId);
      sendStoredFile(res, file);
    }),
  );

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
      const message = error.type === "entity.too.large" || !error.message ? "Request is too large." : error.message;
      return res.status(413).json({ error: message });
    }
    if (error?.status && error.status >= 400 && error.status < 500) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error(error);
    return res.status(500).json({ error: "Something went wrong." });
  });

  return app;
}
