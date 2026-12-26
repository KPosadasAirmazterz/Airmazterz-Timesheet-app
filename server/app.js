import fs, { createReadStream } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { fillHirePage } from "../public/hire-content.js";
import { defaultReverseGeocode } from "./geocode.js";
import { adminWeek, approveInHouseTimesheet, correctWorkerPunch } from "./admin.js";
import {
  completeAdminInvite,
  createAdminInvite,
  createAdminWithInvite,
  listActiveAdmins,
  openAdminInvite,
} from "./admin-invites.js";
import { geocodeAddress } from "./geocode.js";
import { readMapTile } from "./map-tile.js";
import { addMissedPunch, adminCompanyWorkerQuickView, clockOutWorkerPunch, editWorkerPunch, workerHoursWeek } from "./punch-admin.js";
import { setWorkerLunch } from "./lunch.js";
import { readCompanyAttachment, saveCompanyAttachment, uploadByteLimit } from "./attachments.js";
import { adminFromAgentToken, createAgentToken, handleAgentCommand, listApiKeys, revokeAgentToken } from "./agent.js";
import { bearerToken, changeAdminPassword, login, readSession, revokeSession } from "./auth.js";
import {
  authenticationOptions,
  authenticationVerify,
  listOwnPasskeys,
  listPasskeysForAdmin,
  registrationOptions,
  registrationVerify,
  revokePasskey,
} from "./passkeys.js";
import {
  activityFeed,
  assignmentPage,
  assignProjectFromBody,
  addCompanyForemanFromBody,
  companiesPage,
  createCompanyFromBody,
  createCompanyFromUpload,
  createJobSiteFromBody,
  outNow,
  addCompanyProposalFromUpload,
  previewProposalFromUpload,
  readScope,
  removeCompanyForemanFromBody,
  removeCompanyProposalFromBody,
  reactivateCompanyForemanFromBody,
  setForemanPinFromBody,
  setCompanyOwnerFromBody,
  setProjectOwnerFromBody,
  setWorkerNoteFromBody,
  setCompanyPortalFromBody,
  placeWorkerFromBody,
  setWorkerAssignmentFromBody,
  setWorkerPayRateFromBody,
  updateCompanyFromBody,
  deactivateJobSite,
  archiveCompanyFromBody,
  deleteCompanyFromBody,
  unarchiveCompanyFromBody,
  workerNotes,
} from "./dashboard.js";
import { listWorkerDocuments, readWorkerDocument, saveWorkerDocument } from "./documents.js";
import {
  addWorkerNote,
  createRosterWorker,
  deactivateRosterWorker,
  reactivateRosterWorker,
  rosterPage,
  updateWorkerTrade,
  workerProfile,
} from "./roster.js";
import {
  approveTimesheet,
  flagTimesheet,
  portalDashboard,
  portalLogin,
  portalQueue,
  portalWorkerQuickView,
  readCompanySession,
  revokeCompanySession,
} from "./portal.js";
import { invoiceCsv, invoiceWeek } from "./invoice.js";
import { isOfficeAdmin, isSuperAdmin, SUPER_ADMIN_ERROR } from "./roles.js";
import { getCompanyProposalFile } from "./companies.js";
import { contentDisposition } from "./proposal.js";
import { handleMailboxItem, listMailbox, openMailboxItem, pendingApprovals } from "./mailbox.js";
import {
  changePortalPin,
  changeWorkerPin,
  revealCompanyPin,
  revealForemanPin,
  revealWorkerPin,
  setWorkerPin,
} from "./pin-access.js";
import { clock, submitTimesheet, weekPayload, workerAssignment } from "./timesheet.js";
import { getApplicant, listApplicants, receiveApplication } from "./applicants.js";
import {
  existingEmployeeStatus,
  readW9ForToken,
  registerExistingEmployee,
  revealEmployeeLast4,
  revealW9Tin,
  saveW9,
} from "./existing-employee.js";
import {
  approveApplicant,
  attachPacket,
  hirePlacements,
  listWorkers,
  openHireLink,
  revealField,
  revealWorkerField,
  sendHireLink,
  submitHireLink,
  savePacketReview,
  saveWorkerPacketReview,
  viewPacket,
  viewWorker,
} from "./new-hire.js";
import { deleteExpiredRecords, retentionPage, saveRetentionYears } from "./retention.js";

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
  const webauthn = options.webauthn || {};
  const reverseGeocode = options.reverseGeocode || defaultReverseGeocode();

  app.use(securityHeaders);
  app.use((req, res, next) => {
    const hireSubmit = req.method === "POST" && /^\/api\/hire\/[^/]+$/.test(req.path);
    return express.json({ limit: hireSubmit ? "400kb" : "32kb" })(req, res, next);
  });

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

  function requireCompany(req, res, next) {
    const token = bearerToken(req);
    const company = token ? readCompanySession(db, token) : null;
    if (company) {
      req.company = company;
      req.companySessionId = company.sessionId;
      return next();
    }
    if (token && !readSession(db, token).error) {
      return res.status(403).json({ error: "Company login required." });
    }
    return res.status(401).json({ error: "Company login required." });
  }

  function requireAdmin(req, res, next) {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: "Login required." });
    const session = readSession(db, token);
    if (!session.error) {
      req.employee = session.employee;
      req.sessionId = session.sessionId;
      if (!isOfficeAdmin(req.employee.role)) {
        return res.status(403).json({ error: "Administrator login required." });
      }
      return next();
    }
    const agent = adminFromAgentToken(db, token);
    if (!agent) return res.status(401).json({ error: session.error });
    req.employee = agent.employee;
    req.sessionId = "api-key";
    return next();
  }

  function requireAdminSession(req, res, next) {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: "Login required." });
    const session = readSession(db, token);
    if (session.error) return res.status(401).json({ error: session.error });
    req.employee = session.employee;
    req.sessionId = session.sessionId;
    if (!isOfficeAdmin(req.employee.role)) {
      return res.status(403).json({ error: "Administrator login required." });
    }
    return next();
  }

  // Crew sessions already 403 inside requireAdmin. A live company, foreman, or
  // portal PIN session is not an employee session, so reject it here as 403.
  // A deactivated admin's API key still falls through to requireAdmin and 401s.
  function requireAdminButton(req, res, next) {
    const token = bearerToken(req);
    if (token && readCompanySession(db, token)) {
      return res.status(403).json({ error: "Administrator login required." });
    }
    return requireAdmin(req, res, next);
  }

  function requireSuperAdmin(req, res, next) {
    return requireAdmin(req, res, () => {
      if (!isSuperAdmin(req.employee?.role)) {
        return res.status(403).json({ error: SUPER_ADMIN_ERROR });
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

  app.post(
    "/api/passkeys/register/options",
    requireSession,
    asyncRoute(async (req, res) => {
      const result = await registrationOptions(db, req, webauthn);
      res.status(result.status).json(result.body);
    }),
  );

  app.post(
    "/api/passkeys/register/verify",
    requireSession,
    asyncRoute(async (req, res) => {
      const result = await registrationVerify(db, req, webauthn, req.body);
      res.status(result.status).json(result.body);
    }),
  );

  app.get("/api/passkeys", requireSession, (req, res) => {
    res.json(listOwnPasskeys(db, req.employee.id));
  });

  app.post(
    "/api/passkeys/login/options",
    asyncRoute(async (req, res) => {
      const result = await authenticationOptions(db, req, webauthn);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.post(
    "/api/passkeys/login/verify",
    asyncRoute(async (req, res) => {
      const result = await authenticationVerify(db, req, webauthn, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.get("/api/admin/passkeys", requireAdmin, (req, res) => {
    res.json(listPasskeysForAdmin(db));
  });

  app.post("/api/admin/passkeys/:id/revoke", requireAdmin, (req, res) => {
    const result = revokePasskey(db, req.params.id, req.employee);
    res.status(result.status).json(result.body);
  });

  app.post("/api/logout", requireSession, (req, res) => {
    revokeSession(db, req.sessionId);
    res.json({ ok: true });
  });

  app.get("/api/me", requireSession, (req, res) => {
    res.json(req.employee);
  });

  app.post(
    "/api/pin",
    (req, res, next) => {
      const token = bearerToken(req);
      if (token && readCompanySession(db, token)) {
        return res.status(403).json({ error: "Worker login required." });
      }
      return requireCrew(req, res, next);
    },
    asyncRoute(async (req, res) => {
      const result = await changeWorkerPin(db, req, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.get("/api/projects", requireSession, (req, res) => {
    if (!isOfficeAdmin(req.employee.role)) {
      const project = workerAssignment(db, req.employee.id).project;
      res.json({ projects: project ? [{ id: project.id, name: project.name }] : [] });
      return;
    }
    const projects = db
      .prepare("SELECT id, name FROM projects WHERE active = 1 ORDER BY name COLLATE NOCASE")
      .all();
    res.json({ projects });
  });

  app.get("/api/week", requireSession, (req, res, next) => {
    try {
      res.json(weekPayload(db, req.employee.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/clock", requireSession, asyncRoute(async (req, res) => {
    const punch = await clock(db, req.employee, req.body, reverseGeocode);
    let week = null;
    try {
      week = weekPayload(db, req.employee.id);
    } catch {
      week = null;
    }
    res.json({ punch, week });
  }));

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

  app.get("/api/admin/assignments", requireAdmin, (req, res, next) => {
    try {
      res.json(assignmentPage(db));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/assignment", requireAdmin, (req, res, next) => {
    try {
      res.json(setWorkerAssignmentFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/place", requireAdmin, (req, res, next) => {
    try {
      res.json(placeWorkerFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/pay-rate", requireSuperAdmin, (req, res, next) => {
    try {
      res.json(setWorkerPayRateFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/week", requireAdmin, (req, res, next) => {
    try {
      const weekEnding = typeof req.query.weekEnding === "string" && req.query.weekEnding ? req.query.weekEnding : undefined;
      res.json(adminWeek(db, weekEnding));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/invoice.csv", requireSuperAdmin, (req, res, next) => {
    try {
      const file = invoiceCsv(db, req.query, req.employee);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${file.filename}"`);
      res.send(file.body);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/invoice", requireSuperAdmin, (req, res, next) => {
    try {
      res.json(invoiceWeek(db, req.query));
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
      const archived = req.query?.archived === "1" || req.query?.archived === "true";
      res.json(companiesPage(db, { scope: readScope(req), viewerId: req.employee.id, archived }));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/companies/:companyId/workers/:workerId", requireAdminButton, (req, res, next) => {
    try {
      const weekEnding = typeof req.query.weekEnding === "string" && req.query.weekEnding ? req.query.weekEnding : undefined;
      res.json(adminCompanyWorkerQuickView(db, req.params.companyId, req.params.workerId, weekEnding));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/lunch", requireAdminButton, (req, res, next) => {
    try {
      res.json(setWorkerLunch(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin/proposals/extract",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(await previewProposalFromUpload(db, req.employee, req));
    }),
  );

  app.post(
    "/api/admin/companies",
    requireAdmin,
    asyncRoute(async (req, res) => {
      if ((req.get("content-type") || "").includes("multipart/form-data")) {
        res.status(201).json(await createCompanyFromUpload(db, req.employee, req));
        return;
      }
      res.status(201).json(createCompanyFromBody(db, req.employee, req.body));
    }),
  );

  app.post(
    "/api/admin/companies/:id/proposals",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.status(201).json(await addCompanyProposalFromUpload(db, req.employee, req.params.id, req));
    }),
  );

  app.get("/api/admin/companies/:id/proposals/:proposalId", requireAdmin, (req, res, next) => {
    try {
      const file = getCompanyProposalFile(db, req.params.id, req.params.proposalId);
      res.setHeader("Content-Type", file.contentType);
      res.setHeader("Content-Disposition", contentDisposition(file.filename));
      res.setHeader("Content-Length", String(file.body.length));
      res.end(file.body);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies/:id/proposals/:proposalId/remove", requireAdmin, (req, res, next) => {
    try {
      res.json(removeCompanyProposalFromBody(db, req.employee, req.params.id, req.params.proposalId));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin/companies/:id/portal",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(await setCompanyPortalFromBody(db, req.employee, req.params.id, req.body));
    }),
  );

  app.post(
    "/api/admin/companies/:id/foremen",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.status(201).json(await addCompanyForemanFromBody(db, req.employee, req.params.id, req.body));
    }),
  );

  app.post(
    "/api/admin/companies/:id/foremen/:foremanId/remove",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(removeCompanyForemanFromBody(db, req.employee, req.params.id, req.params.foremanId));
    }),
  );

  app.post(
    "/api/admin/companies/:id/foremen/:foremanId/reactivate",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(await reactivateCompanyForemanFromBody(db, req.employee, req.params.id, req.params.foremanId));
    }),
  );

  app.post(
    "/api/admin/companies/:id/foremen/:foremanId/pin",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(await setForemanPinFromBody(db, req.employee, req.params.id, req.params.foremanId, req.body));
    }),
  );

  app.post("/api/admin/companies/:id/portal/pin/reveal", requireAdminButton, (req, res, next) => {
    try {
      res.json(revealCompanyPin(db, req.employee, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies/:id/foremen/:foremanId/pin/reveal", requireAdminButton, (req, res, next) => {
    try {
      res.json(revealForemanPin(db, req.employee, req.params.id, req.params.foremanId));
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

  app.post("/api/admin/companies/:id/delete", requireAdminButton, (req, res, next) => {
    try {
      res.json(deleteCompanyFromBody(db, req.employee, req.params.id, req.body, uploadDir));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies/:id/archive", requireAdminButton, (req, res, next) => {
    try {
      res.json(archiveCompanyFromBody(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/companies/:id/unarchive", requireAdminButton, (req, res, next) => {
    try {
      res.json(unarchiveCompanyFromBody(db, req.employee, req.params.id));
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

  app.post(
    "/api/admin/companies/:id/attachments",
    requireAdmin,
    asyncRoute(async (req, res) => {
      if (!uploadDir) {
        const error = new Error("Uploads are not configured.");
        error.status = 500;
        throw error;
      }
      const saved = await saveCompanyAttachment(db, {
        uploadDir,
        employee: req.employee,
        companyId: req.params.id,
        req,
        maxBytes: maxUploadBytes,
      });
      res.status(201).json(saved);
    }),
  );

  app.get(
    "/api/admin/companies/:id/attachments/:attachmentId",
    requireAdmin,
    asyncRoute(async (req, res) => {
      if (!uploadDir) {
        const error = new Error("Uploads are not configured.");
        error.status = 500;
        throw error;
      }
      const file = await readCompanyAttachment(db, uploadDir, req.params.id, req.params.attachmentId);
      res.setHeader("Content-Type", file.contentType);
      res.setHeader("Content-Disposition", file.disposition);
      res.setHeader("Content-Length", String(file.size));
      const stream = createReadStream(file.path);
      stream.on("error", () => {
        if (!res.headersSent) res.status(404).json({ error: "File not found." });
        else res.destroy();
      });
      stream.pipe(res);
    }),
  );

  app.post("/api/admin/projects", requireAdmin, (req, res, next) => {
    try {
      res.status(201).json(createJobSiteFromBody(db, req.employee, req.body));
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

  app.post("/api/admin/projects/:id/deactivate", requireAdminButton, (req, res, next) => {
    try {
      res.json(deactivateJobSite(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/workers", requireAdmin, (req, res, next) => {
    try {
      const notes = workerNotes(db);
      const packets = new Map(listWorkers(db).workers.map((worker) => [worker.id, worker.hasPacket]));
      res.json({
        workers: notes.workers.map((worker) => ({
          ...worker,
          hasPacket: packets.get(worker.id) === true,
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/workers/:id/note", requireAdmin, (req, res, next) => {
    try {
      res.json(setWorkerNoteFromBody(db, req.employee, req.params.id, req.body));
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

  app.get("/api/admin/employees/:id/hours", requireAdminButton, (req, res, next) => {
    try {
      const weekEnding = typeof req.query.weekEnding === "string" && req.query.weekEnding ? req.query.weekEnding : undefined;
      const companyId = typeof req.query.companyId === "string" && req.query.companyId ? req.query.companyId : undefined;
      res.json(workerHoursWeek(db, req.params.id, weekEnding, companyId));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/trade", requireAdmin, (req, res, next) => {
    try {
      res.json(updateWorkerTrade(db, req.employee, req.params.id, req.body));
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

  app.post("/api/admin/employees/:id/deactivate", requireAdminButton, (req, res, next) => {
    try {
      res.json(deactivateRosterWorker(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin/employees/:id/reactivate",
    requireAdminButton,
    asyncRoute(async (req, res) => {
      res.json(await reactivateRosterWorker(db, req.employee, req.params.id, req.body));
    }),
  );

  app.post(
    "/api/admin/employees/:id/pin",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(await setWorkerPin(db, req.employee, req.params.id, req.body?.pin));
    }),
  );

  app.post("/api/admin/employees/:id/w9-tin/reveal", requireAdminButton, (req, res, next) => {
    try {
      res.json(revealW9Tin(db, req.employee, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/ssn-last4/reveal", requireAdminButton, (req, res, next) => {
    try {
      res.json(revealEmployeeLast4(db, req.employee, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/employees/:id/pin/reveal", requireAdminButton, (req, res, next) => {
    try {
      res.json(revealWorkerPin(db, req.employee, req.params.id));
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

  app.post(
    "/api/admin/timesheets/:id/approve",
    requireAdmin,
    asyncRoute(async (req, res) => {
      res.json(await approveInHouseTimesheet(db, req.employee, req.params.id, req.body?.password, req));
    }),
  );

  app.post("/api/admin/punches/:id/correct", requireAdminButton, (req, res, next) => {
    try {
      res.json(correctWorkerPunch(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/punches/:id/edit", requireAdminButton, (req, res, next) => {
    try {
      res.json(editWorkerPunch(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/punches/:id/clock-out", requireAdminButton, (req, res, next) => {
    try {
      res.json(clockOutWorkerPunch(db, req.employee, req.params.id, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/punches", requireAdminButton, (req, res, next) => {
    try {
      res.status(201).json(addMissedPunch(db, req.employee, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/geocode", requireAdmin, asyncRoute(async (req, res) => {
    res.json(await geocodeAddress(req.body));
  }));

  app.get("/map-tile/:z/:x/:y", asyncRoute(async (req, res) => {
    const tile = await readMapTile(req.params.z, req.params.x, req.params.y);
    res.setHeader("Content-Type", tile.contentType);
    res.setHeader("Cache-Control", "public, max-age=21600");
    res.end(tile.buffer);
  }));

  app.get("/api/admin/agent-tokens", requireAdmin, (req, res, next) => {
    try {
      res.json({ keys: listApiKeys(db) });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/agent-tokens", requireAdmin, (req, res, next) => {
    try {
      const created = createAgentToken(db, req.body?.label, { employee: req.employee });
      res.status(201).json({
        id: created.id,
        label: created.label,
        token: created.token,
        createdAt: created.createdAt,
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/agent-tokens/:id/revoke", requireAdmin, (req, res, next) => {
    try {
      const revoked = revokeAgentToken(db, req.params.id, { employee: req.employee });
      res.json({
        id: revoked.id,
        label: revoked.label,
        revokedAt: revoked.revokedAt,
        already: revoked.already,
        status: "revoked",
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/pending-approvals", requireAdmin, (req, res, next) => {
    try {
      res.json(pendingApprovals(db));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/mailbox", requireAdmin, (req, res, next) => {
    try {
      res.json(listMailbox(db));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/mailbox/:id/open", requireAdmin, (req, res, next) => {
    try {
      res.json(openMailboxItem(db, req.employee, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/mailbox/:id/handled", requireAdmin, (req, res, next) => {
    try {
      res.json(handleMailboxItem(db, req.employee, req.params.id));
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

  app.get("/api/admin/retention", requireAdmin, (req, res, next) => {
    try {
      res.json(retentionPage(db));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/retention", requireAdmin, (req, res, next) => {
    try {
      res.json(saveRetentionYears(db, req.employee, req.body?.years));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/retention/delete", requireAdmin, (req, res, next) => {
    try {
      res.json(deleteExpiredRecords(db, req.employee, req.body, new Date(), uploadDir));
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

  app.get("/api/admin/admins", requireAdminSession, (req, res) => {
    res.json({ admins: listActiveAdmins(db) });
  });

  app.post(
    "/api/admin/admins",
    requireAdminSession,
    asyncRoute(async (req, res) => {
      const origin = `${req.protocol}://${req.get("host")}`;
      res.status(201).json(await createAdminWithInvite(db, req.body, req.employee, origin));
    }),
  );

  app.post("/api/admin/admins/:id/invite", requireAdminSession, (req, res, next) => {
    try {
      const origin = `${req.protocol}://${req.get("host")}`;
      res.status(201).json(createAdminInvite(db, req.params.id, req.employee, origin));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin-setup/:token", (req, res, next) => {
    try {
      res.json(openAdminInvite(db, req.params.token));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin-setup/:token",
    asyncRoute(async (req, res) => {
      res.json(await completeAdminInvite(db, req.params.token, req.body));
    }),
  );

  app.post(
    "/api/portal/login",
    asyncRoute(async (req, res) => {
      const result = await portalLogin(db, req);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.post("/api/portal/logout", requireCompany, (req, res) => {
    revokeCompanySession(db, req.companySessionId);
    res.json({ ok: true });
  });

  app.post(
    "/api/portal/pin",
    requireCompany,
    asyncRoute(async (req, res) => {
      const result = await changePortalPin(db, req, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.get("/api/portal/dashboard", requireCompany, (req, res, next) => {
    try {
      res.json(portalDashboard(db, req.company));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/portal/workers/:id", requireCompany, (req, res, next) => {
    try {
      res.json(portalWorkerQuickView(db, req.company, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/portal/timesheets", requireCompany, (req, res, next) => {
    try {
      res.json(portalQueue(db, req.company));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/portal/timesheets/:id/approve",
    requireCompany,
    asyncRoute(async (req, res) => {
      res.json(await approveTimesheet(db, req.company, req.params.id, req.body?.pin, undefined, req));
    }),
  );

  app.post(
    "/api/portal/timesheets/:id/flag",
    requireCompany,
    asyncRoute(async (req, res) => {
      res.json(await flagTimesheet(db, req.company, req.params.id, req.body || {}, undefined, req));
    }),
  );

  app.post(
    "/api/existing-employee",
    asyncRoute(async (req, res) => {
      const origin = `${req.protocol}://${req.get("host")}`;
      const result = await registerExistingEmployee(db, req, req.body, origin);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    }),
  );

  app.get("/api/existing-employee/status", (req, res, next) => {
    try {
      res.json(existingEmployeeStatus(db, req.query.token));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/existing-employee/w9", (req, res, next) => {
    try {
      res.json(readW9ForToken(db, req.query.token));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/existing-employee/w9", (req, res, next) => {
    try {
      res.status(201).json(saveW9(db, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/apply", (req, res, next) => {
    try {
      const result = receiveApplication(db, req, req.body);
      if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/applicants", requireAdmin, (req, res, next) => {
    try {
      res.json(listApplicants(db));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/applicants/:id", requireAdmin, (req, res, next) => {
    try {
      res.json(getApplicant(db, req.params.id));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/applicants/:id/packet", requireAdmin, (req, res, next) => {
    try {
      res.json(viewPacket(db, req.params.id, req.employee, "Applicant record"));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/applicants/:id/packet/reveal", requireAdmin, (req, res, next) => {
    try {
      res.json(revealField(db, req.params.id, req.employee, req.body?.field, "Applicant record"));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/applicants/:id/packet/worker", requireAdmin, (req, res, next) => {
    try {
      res.json(attachPacket(db, req.params.id, req.employee, req.body?.employeeId));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/applicants/:id/packet", requireAdmin, (req, res, next) => {
    try {
      res.json(savePacketReview(db, req.params.id, req.employee, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/placements", requireAdmin, (req, res, next) => {
    try {
      res.json(hirePlacements(db));
    } catch (error) {
      next(error);
    }
  });

  app.post(
    "/api/admin/applicants/:id/approve",
    requireAdminButton,
    asyncRoute(async (req, res) => {
      res.status(201).json(await approveApplicant(db, req.params.id, req.employee, req.body));
    }),
  );

  app.post("/api/admin/applicants/:id/hire-link", requireAdmin, (req, res, next) => {
    try {
      const origin = `${req.protocol}://${req.get("host")}`;
      res.status(201).json(sendHireLink(db, req.params.id, req.employee, origin));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/hire/:token", (req, res, next) => {
    try {
      res.json(openHireLink(db, req.params.token));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/hire/:token", (req, res, next) => {
    try {
      res.status(201).json(submitHireLink(db, req.params.token, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/admin/workers/:id/packet", requireAdmin, (req, res, next) => {
    try {
      res.json(viewWorker(db, req.params.id, req.employee));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/workers/:id/packet/reveal", requireAdmin, (req, res, next) => {
    try {
      res.json(revealWorkerField(db, req.params.id, req.employee, req.body?.field));
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/admin/workers/:id/packet", requireAdmin, (req, res, next) => {
    try {
      res.json(saveWorkerPacketReview(db, req.params.id, req.employee, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });

  // Public introduction for people who are not crew yet. The page stores an
  // application only. It does not create a login.
  app.get("/apply", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "apply.html"));
  });

  app.get("/hire/:token", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    fs.readFile(path.join(publicDir, "hire.html"), "utf8", (error, html) => {
      if (error) return next(error);
      res.type("html").send(fillHirePage(html));
    });
  });

  // Same idea as /admin: the shell has no applicant data. The page script
  // sends anyone who is not an admin back to /, and the APIs require an admin.
  app.get("/admin/applicants", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "applicants.html"));
  });

  app.get("/admin/workers/:id", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "workers.html"));
  });

  // The session token lives in sessionStorage, so a normal navigation cannot
  // prove who is asking. This shell has no crew or company data. The page
  // script sends anyone who is not an admin back to /, and every /api/admin
  // route rejects a missing or non-admin session. An admin API key is also
  // accepted there. It is not a crew session and is not a company login.
  app.get("/portal", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "portal.html"));
  });

  app.get("/admin", (_req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(publicDir, "dashboard.html"));
  });

  app.get("/admin/setup/:token", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(publicDir, "admin-setup.html"));
  });

  const passkeyBrowser = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "node_modules",
    "@simplewebauthn",
    "browser",
    "esm",
  );
  app.use(
    "/vendor/simplewebauthn-browser",
    express.static(passkeyBrowser, {
      index: false,
      fallthrough: false,
      setHeaders(res) {
        res.setHeader("Cache-Control", "no-cache");
      },
    }),
  );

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
    if (error?.status === 503) {
      return res.status(503).json({ error: error.message });
    }
    if (error?.status && error.status >= 400 && error.status < 500) {
      if (error.retryAfter) res.setHeader("Retry-After", String(error.retryAfter));
      return res.status(error.status).json({ error: error.message });
    }
    console.error(error);
    return res.status(500).json({ error: "Something went wrong." });
  });

  return app;
}
