import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cleanName, normalizeUsername } from "./accounts.js";
import { centralStamp, recordAdminAudit } from "./audit.js";
import { DEFAULT_GEOFENCE_RADIUS_FT } from "./geofence.js";
import { billRatesText, inspectProposal, safeFilename } from "./proposal.js";
import { isOfficeAdmin } from "./roles.js";
import { recomputeCompanyTimeZones, recomputeProjectTimeZone } from "./timezone.js";

const STORED_ATTACHMENT =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(docx|xlsx|pdf|jpg|png|gif|webp|doc|xls)$/;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function cleanOptional(value, label, max) {
  if (value == null) return "";
  if (typeof value !== "string") fail(400, `${label} is invalid.`);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (cleaned.length > max) fail(400, `${label} must be ${max} characters or fewer.`);
  return cleaned;
}

function cleanEmail(value) {
  const cleaned = cleanOptional(value, "Email", 120);
  if (!cleaned) return "";
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(cleaned)) {
    fail(400, "Enter a valid email address.");
  }
  return cleaned;
}

function asBool(value, label) {
  if (typeof value !== "boolean") fail(400, `${label} must be true or false.`);
  return value;
}

function reservedName(name) {
  if (name.toLowerCase() === "unassigned") {
    fail(400, 'Company name "Unassigned" is reserved.');
  }
}

function blankToNull(value) {
  if (value == null) return null;
  if (typeof value === "string" && !value.trim()) return null;
  return value;
}

function parseCoord(value, label, min, max) {
  const raw = blankToNull(value);
  if (raw == null) return null;
  const number = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(number) || number < min || number > max) {
    fail(400, `${label} is invalid.`);
  }
  return number;
}

function parseRadius(value) {
  const raw = blankToNull(value);
  if (raw == null) return null;
  const number = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(number) || number < 50 || number > 52800) {
    fail(400, "Geofence radius must be between 50 and 52800 feet.");
  }
  return Math.round(number);
}

export function normalizeGeofence(input, current = {}) {
  const hasLat = input && Object.hasOwn(input, "siteLat");
  const hasLng = input && Object.hasOwn(input, "siteLng");
  const hasRadius = input && Object.hasOwn(input, "geofenceRadiusFt");
  const siteLat = hasLat ? parseCoord(input.siteLat, "Site latitude", -90, 90) : current.site_lat ?? current.siteLat ?? null;
  const siteLng = hasLng ? parseCoord(input.siteLng, "Site longitude", -180, 180) : current.site_lng ?? current.siteLng ?? null;
  if ((siteLat == null) !== (siteLng == null)) {
    fail(400, "Enter both site latitude and site longitude, or leave both blank.");
  }
  let geofenceRadiusFt = hasRadius
    ? parseRadius(input.geofenceRadiusFt)
    : current.geofence_radius_ft ?? current.geofenceRadiusFt ?? null;
  if (siteLat != null && siteLng != null && geofenceRadiusFt == null) {
    geofenceRadiusFt = DEFAULT_GEOFENCE_RADIUS_FT;
  }
  return {
    siteLat: siteLat == null ? null : siteLat,
    siteLng: siteLng == null ? null : siteLng,
    geofenceRadiusFt: geofenceRadiusFt == null ? null : geofenceRadiusFt,
  };
}

export function requireActiveAdmin(db, ownerId) {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    fail(400, "Owner is required and must be an active admin.");
  }
  const row = db
    .prepare("SELECT id, username, display_name AS name, role, active FROM employees WHERE id = ?")
    .get(ownerId.trim());
  if (!row || !isOfficeAdmin(row.role) || row.active !== 1) fail(400, "Owner must be an active admin.");
  return row;
}

export function adminIdByUsername(db, username) {
  const normalized = normalizeUsername(username);
  if (!normalized) fail(400, "Owner is required and must be an active admin username.");
  const row = db
    .prepare("SELECT id, role, active FROM employees WHERE username = ?")
    .get(normalized);
  if (!row || !isOfficeAdmin(row.role) || row.active !== 1) {
    fail(400, `No active admin with username ${normalized}.`);
  }
  return row.id;
}

function loadBillRates(db, companyId) {
  return db
    .prepare(
      `SELECT trade, hourly_rate AS rate
       FROM company_bill_rates
       WHERE company_id = ?
       ORDER BY position`,
    )
    .all(companyId);
}

export function currentBillRates(db, companyId) {
  return loadBillRates(db, companyId);
}

export function billRatesChanged(current, next) {
  if (current.length !== next.length) return true;
  return current.some(
    (rate, index) => rate.trade !== next[index].trade || Number(rate.rate) !== Number(next[index].rate),
  );
}

function proposalFilename(db, companyId) {
  const row = db
    .prepare(
      `SELECT filename FROM company_proposal_files
       WHERE company_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    )
    .get(companyId);
  return row?.filename || "";
}

function companySnapshot(db, row) {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contact_name,
    phone: row.phone,
    email: row.email || "",
    city: row.city,
    address: row.address,
    active: row.active === 1,
    archived: row.archived === 1,
    ownerId: row.owner_id,
    overtimeTerms: row.overtime_terms || "",
    billRates: billRatesText(loadBillRates(db, row.id)),
    proposalFile: proposalFilename(db, row.id),
    siteLat: row.site_lat == null ? null : row.site_lat,
    siteLng: row.site_lng == null ? null : row.site_lng,
    geofenceRadiusFt: row.geofence_radius_ft == null ? null : row.geofence_radius_ft,
  };
}

const MAX_BILL_RATES = 40;

export function normalizeBillRates(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(400, "Invalid request.");
  if (value.length > MAX_BILL_RATES) fail(400, "Too many bill rates.");
  const seen = new Set();
  const rates = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail(400, "Invalid request.");
    const trade = cleanOptional(item.trade, "Trade or position", 80);
    const rateText = item.rate == null ? "" : String(item.rate).trim();
    if (!trade && !rateText) continue;
    if (!trade || !rateText || !/[A-Za-z]/.test(trade)) {
      fail(400, "Enter a trade or position and a bill rate, or remove the row.");
    }
    const cleaned = rateText.replace(/[$,\s]/g, "");
    if (!/^\d{1,5}(\.\d{1,2})?$/.test(cleaned)) {
      fail(400, "Bill rate must be greater than 0 and at most 10000.");
    }
    const rate = Number(cleaned);
    if (!(rate > 0) || rate > 10000) fail(400, "Bill rate must be greater than 0 and at most 10000.");
    const key = trade.toLowerCase();
    if (seen.has(key)) fail(400, "Each trade or position can only be listed once.");
    seen.add(key);
    rates.push({ trade, rate });
  }
  return rates;
}

function storedProposal(proposal) {
  if (proposal == null) return null;
  if (!Buffer.isBuffer(proposal.buffer)) fail(400, "Choose a PDF or Word file (.docx).");
  const inspected = inspectProposal(proposal.filename, proposal.buffer);
  if (!inspected.ok) fail(400, inspected.error);
  return {
    filename: safeFilename(proposal.filename, inspected.kind === "pdf" ? "proposal.pdf" : "proposal.docx"),
    contentType: inspected.contentType,
    buffer: proposal.buffer,
  };
}

function insertProposalFile(db, companyId, proposal, actor, now = new Date()) {
  const id = crypto.randomUUID();
  const who = actorOf(actor);
  const createdAt = now.toISOString();
  db.prepare(
    `INSERT INTO company_proposal_files (
       id, company_id, filename, content_type, size_bytes, body, uploaded_by, created_at, central_time
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    companyId,
    proposal.filename,
    proposal.contentType,
    proposal.buffer.length,
    proposal.buffer,
    who,
    createdAt,
    centralStamp(now),
  );
  return {
    id,
    filename: proposal.filename,
    contentType: proposal.contentType,
    sizeBytes: proposal.buffer.length,
    uploadedBy: who,
    createdAt,
    centralTime: centralStamp(now),
  };
}

function replaceBillRates(db, companyId, rates) {
  db.prepare("DELETE FROM company_bill_rates WHERE company_id = ?").run(companyId);
  const insert = db.prepare(
    `INSERT INTO company_bill_rates (company_id, position, trade, hourly_rate) VALUES (?, ?, ?, ?)`,
  );
  rates.forEach((rate, index) => insert.run(companyId, index, rate.trade, rate.rate));
}

function projectSnapshot(row) {
  return {
    id: row.id,
    name: row.name,
    active: row.active === 1,
    companyId: row.company_id ?? null,
    ownerId: row.owner_id ?? null,
  };
}

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function actorOf(actor) {
  return actor || "cli";
}

export function getCompany(db, id) {
  if (typeof id !== "string" || !id) return null;
  return db.prepare("SELECT * FROM companies WHERE id = ?").get(id) || null;
}

export function companyIsArchived(company) {
  return company?.archived === 1;
}

export function requireOpenCompany(db, companyId) {
  const company = getCompany(db, companyId);
  if (!company) fail(400, "Company not found.");
  if (companyIsArchived(company)) fail(400, "That company is archived.");
  return company;
}

export function companyByName(db, name) {
  const cleaned = cleanName(name, "Company name");
  const row = db.prepare("SELECT * FROM companies WHERE name = ?").get(cleaned);
  if (!row) fail(404, `No company named "${cleaned}".`);
  return row;
}

export function projectByName(db, name) {
  const cleaned = cleanName(name, "Project name");
  const row = db.prepare("SELECT * FROM projects WHERE name = ?").get(cleaned);
  if (!row) fail(404, `No project named "${cleaned}".`);
  return row;
}

export function createCompany(db, input, actor) {
  const name = cleanName(input?.name, "Company name");
  reservedName(name);
  const contactName = cleanOptional(input?.contactName, "Contact name", 80);
  const phone = cleanOptional(input?.phone, "Phone", 40);
  const email = cleanEmail(input?.email);
  const city = cleanOptional(input?.city, "City", 80);
  const address = cleanOptional(input?.address, "Address", 200);
  const active = input?.active == null ? true : asBool(input.active, "Active");
  const owner = requireActiveAdmin(db, input?.ownerId);
  const overtimeTerms = cleanOptional(input?.overtimeTerms, "Overtime terms", 500);
  const billRates = normalizeBillRates(input?.billRates);
  const proposal = storedProposal(input?.proposal);
  const geofence = normalizeGeofence(input || {});
  const clash = db.prepare("SELECT id FROM companies WHERE name = ?").get(name);
  if (clash) fail(400, `Company "${name}" already exists.`);
  const id = crypto.randomUUID();
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const after = {
    id,
    name,
    contactName,
    phone,
    email,
    city,
    address,
    active,
    ownerId: owner.id,
    overtimeTerms,
    billRates: billRatesText(billRates),
    proposalFile: proposal?.filename || "",
    siteLat: geofence.siteLat,
    siteLng: geofence.siteLng,
    geofenceRadiusFt: geofence.geofenceRadiusFt,
  };
  db.transaction(() => {
    db.prepare(
      `INSERT INTO companies (
         id, name, contact_name, phone, email, city, address, active, owner_id, overtime_terms,
         site_lat, site_lng, geofence_radius_ft, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      name,
      contactName,
      phone,
      email,
      city,
      address,
      active ? 1 : 0,
      owner.id,
      overtimeTerms,
      geofence.siteLat,
      geofence.siteLng,
      geofence.geofenceRadiusFt,
      now,
      now,
    );
    replaceBillRates(db, id, billRates);
    if (proposal) insertProposalFile(db, id, proposal, actor, nowDate);
    recomputeCompanyTimeZones(db, id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "company.create",
      targetType: "company",
      targetId: id,
      before: null,
      after,
    });
  })();
  return after;
}

export function updateCompany(db, id, patch, actor) {
  const current = getCompany(db, id);
  if (!current) fail(404, "Company not found.");
  const next = {
    name: patch?.name == null ? current.name : cleanName(patch.name, "Company name"),
    contactName: patch?.contactName == null ? current.contact_name : cleanOptional(patch.contactName, "Contact name", 80),
    phone: patch?.phone == null ? current.phone : cleanOptional(patch.phone, "Phone", 40),
    email: patch?.email == null ? current.email || "" : cleanEmail(patch.email),
    city: patch?.city == null ? current.city : cleanOptional(patch.city, "City", 80),
    address: patch?.address == null ? current.address : cleanOptional(patch.address, "Address", 200),
    active: patch?.active == null ? current.active === 1 : asBool(patch.active, "Active"),
    overtimeTerms:
      patch?.overtimeTerms == null ? current.overtime_terms || "" : cleanOptional(patch.overtimeTerms, "Overtime terms", 500),
  };
  const geofence = normalizeGeofence(patch || {}, current);
  const nextRates = Object.hasOwn(patch || {}, "billRates") ? normalizeBillRates(patch.billRates) : loadBillRates(db, current.id);
  reservedName(next.name);
  if (next.name.toLowerCase() !== current.name.toLowerCase()) {
    const clash = db.prepare("SELECT id FROM companies WHERE name = ?").get(next.name);
    if (clash) fail(400, `Company "${next.name}" already exists.`);
  }
  const before = companySnapshot(db, current);
  const after = {
    ...before,
    ...next,
    ownerId: current.owner_id,
    billRates: billRatesText(nextRates),
    proposalFile: before.proposalFile,
    siteLat: geofence.siteLat,
    siteLng: geofence.siteLng,
    geofenceRadiusFt: geofence.geofenceRadiusFt,
  };
  if (same(before, after)) return after;
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET name = ?, contact_name = ?, phone = ?, email = ?, city = ?, address = ?, active = ?, overtime_terms = ?,
           site_lat = ?, site_lng = ?, geofence_radius_ft = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      next.name,
      next.contactName,
      next.phone,
      next.email,
      next.city,
      next.address,
      next.active ? 1 : 0,
      next.overtimeTerms,
      geofence.siteLat,
      geofence.siteLng,
      geofence.geofenceRadiusFt,
      now,
      current.id,
    );
    if (Object.hasOwn(patch || {}, "billRates")) replaceBillRates(db, current.id, nextRates);
    recomputeCompanyTimeZones(db, current.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "company.update",
      targetType: "company",
      targetId: current.id,
      before,
      after,
    });
  })();
  return after;
}

export function setCompanyOwner(db, id, ownerId, actor) {
  const current = getCompany(db, id);
  if (!current) fail(404, "Company not found.");
  const owner = requireActiveAdmin(db, ownerId);
  const before = companySnapshot(db, current);
  const after = { ...before, ownerId: owner.id };
  if (same(before, after)) return after;
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare("UPDATE companies SET owner_id = ?, updated_at = ? WHERE id = ?").run(owner.id, now, current.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "company.set_owner",
      targetType: "company",
      targetId: current.id,
      before,
      after,
    });
  })();
  return after;
}

function loadProject(db, id) {
  if (typeof id !== "string" || !id) return null;
  return db.prepare("SELECT id, name, active, company_id, owner_id FROM projects WHERE id = ?").get(id) || null;
}

export function assignProject(db, projectId, companyId, actor) {
  const project = loadProject(db, projectId);
  if (!project) fail(404, "Project not found.");
  if (companyId != null) {
    requireOpenCompany(db, companyId);
  }
  const before = projectSnapshot(project);
  const after = { ...before, companyId: companyId ?? null };
  if (same(before, after)) return after;
  db.transaction(() => {
    db.prepare("UPDATE projects SET company_id = ? WHERE id = ?").run(after.companyId, project.id);
    recomputeProjectTimeZone(db, project.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "project.assign",
      targetType: "project",
      targetId: project.id,
      before,
      after,
    });
  })();
  return after;
}

export function setProjectOwner(db, projectId, ownerId, actor) {
  const project = loadProject(db, projectId);
  if (!project) fail(404, "Project not found.");
  const owner = requireActiveAdmin(db, ownerId);
  const before = projectSnapshot(project);
  const after = { ...before, ownerId: owner.id };
  if (same(before, after)) return after;
  db.transaction(() => {
    db.prepare("UPDATE projects SET owner_id = ? WHERE id = ?").run(owner.id, project.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "project.set_owner",
      targetType: "project",
      targetId: project.id,
      before,
      after,
    });
  })();
  return after;
}

export function addCompanyProposal(db, companyId, input, actor) {
  const company = getCompany(db, companyId);
  if (!company) fail(404, "Company not found.");
  const proposal = storedProposal(input);
  if (!proposal) fail(400, "Choose a PDF or Word file (.docx).");
  const now = new Date();
  let saved;
  db.transaction(() => {
    saved = insertProposalFile(db, company.id, proposal, actor, now);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "proposal.add",
      targetType: "company",
      targetId: company.id,
      before: null,
      after: {
        name: company.name,
        filename: saved.filename,
        sizeBytes: saved.sizeBytes,
        uploadedBy: saved.uploadedBy,
      },
      now,
    });
  })();
  return saved;
}

export function removeCompanyProposal(db, companyId, proposalId, actor) {
  const company = getCompany(db, companyId);
  if (!company) fail(404, "Company not found.");
  if (typeof proposalId !== "string" || !proposalId) fail(404, "That proposal was not found.");
  const row = db
    .prepare(
      `SELECT id, filename FROM company_proposal_files WHERE id = ? AND company_id = ?`,
    )
    .get(proposalId, company.id);
  if (!row) fail(404, "That proposal was not found.");
  const now = new Date();
  db.transaction(() => {
    const changed = db
      .prepare("DELETE FROM company_proposal_files WHERE id = ? AND company_id = ?")
      .run(row.id, company.id);
    if (changed.changes !== 1) fail(404, "That proposal was not found.");
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "proposal.remove",
      targetType: "company",
      targetId: company.id,
      before: { name: company.name, filename: row.filename },
      after: { name: company.name, filename: row.filename, status: "removed" },
      now,
    });
  })();
  return { id: row.id, filename: row.filename };
}

export function getCompanyProposalFile(db, companyId, proposalId) {
  const company = getCompany(db, companyId);
  if (!company) fail(404, "Company not found.");
  if (typeof proposalId !== "string" || !proposalId) fail(404, "That proposal was not found.");
  const row = db
    .prepare(
      `SELECT filename, content_type, body
       FROM company_proposal_files
       WHERE id = ? AND company_id = ?`,
    )
    .get(proposalId, company.id);
  if (!row) fail(404, "That proposal was not found.");
  return { filename: row.filename, contentType: row.content_type, body: row.body };
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function projectHasHistory(db, projectId) {
  const checks = [
    "SELECT 1 AS ok FROM punches WHERE project_id = ? LIMIT 1",
    "SELECT 1 AS ok FROM timesheets WHERE project_id = ? LIMIT 1",
    "SELECT 1 AS ok FROM mailbox_items WHERE project_id = ? LIMIT 1",
    "SELECT 1 AS ok FROM hour_resets WHERE project_id = ? LIMIT 1",
    "SELECT 1 AS ok FROM timesheet_flags WHERE project_id = ? LIMIT 1",
  ];
  return checks.some((sql) => db.prepare(sql).get(projectId));
}

function unlinkAttachment(uploadDir, storedName) {
  if (!uploadDir || typeof storedName !== "string" || !STORED_ATTACHMENT.test(storedName)) return;
  const root = path.resolve(uploadDir);
  const full = path.resolve(root, storedName);
  if (path.dirname(full) !== root) return;
  try {
    fs.unlinkSync(full);
  } catch {
    // A missing file should not undo a completed company delete.
  }
}

/**
 * Permanently removes a company. Partner logins, sessions, foremen, bill rates,
 * proposals, and uploaded files go with it. Workers stay on the roster and are
 * unassigned from the company. Job sites with no punches, timesheets, mailbox
 * items, hour resets, or flags are deleted. Job sites with that history stay,
 * detached from the company, so hours remain. Approved timesheet company ids
 * are cleared; the stored company name on those sheets stays.
 */
function setCompanyArchived(db, id, archived, actor) {
  const current = getCompany(db, id);
  if (!current) fail(404, "Company not found.");
  const before = companySnapshot(db, current);
  if (companyIsArchived(current) === archived) return before;
  const now = new Date().toISOString();
  const after = { ...before, archived };
  db.transaction(() => {
    db.prepare("UPDATE companies SET archived = ?, updated_at = ? WHERE id = ?").run(archived ? 1 : 0, now, current.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: archived ? "company.archive" : "company.unarchive",
      targetType: "company",
      targetId: current.id,
      before,
      after,
    });
  })();
  return after;
}

export function archiveCompany(db, id, actor) {
  return setCompanyArchived(db, id, true, actor);
}

export function unarchiveCompany(db, id, actor) {
  return setCompanyArchived(db, id, false, actor);
}

export function deleteCompany(db, id, actor, { uploadDir } = {}) {
  const current = getCompany(db, id);
  if (!current) fail(404, "Company not found.");
  const before = companySnapshot(db, current);
  const attachments = db
    .prepare("SELECT stored_name FROM company_attachments WHERE company_id = ?")
    .all(current.id);
  const projects = db.prepare("SELECT id, name FROM projects WHERE company_id = ?").all(current.id);
  const removedSites = [];
  const keptSites = [];
  db.transaction(() => {
    db.prepare("DELETE FROM company_sessions WHERE company_id = ?").run(current.id);
    db.prepare("DELETE FROM company_foremen WHERE company_id = ?").run(current.id);
    db.prepare("DELETE FROM timesheet_flags WHERE company_id = ?").run(current.id);
    // Approved sheets are locked against edits. Clear the company id, then restore the lock.
    db.exec("DROP TRIGGER IF EXISTS timesheets_lock_approved");
    db.prepare("UPDATE timesheets SET approved_company_id = NULL WHERE approved_company_id = ?").run(current.id);
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS timesheets_lock_approved
      BEFORE UPDATE ON timesheets
      WHEN OLD.approved_at IS NOT NULL
      BEGIN
        SELECT RAISE(ABORT, 'approved timesheet is locked');
      END;
    `);
    db.prepare("UPDATE employees SET company_id = NULL WHERE company_id = ?").run(current.id);
    for (const project of projects) {
      if (projectHasHistory(db, project.id)) {
        db.prepare("UPDATE projects SET company_id = NULL WHERE id = ?").run(project.id);
        keptSites.push(project.name);
        continue;
      }
      db.prepare("UPDATE employees SET assigned_project_id = NULL WHERE assigned_project_id = ?").run(project.id);
      db.prepare("DELETE FROM projects WHERE id = ?").run(project.id);
      removedSites.push(project.name);
    }
    db.prepare("DELETE FROM company_bill_rates WHERE company_id = ?").run(current.id);
    db.prepare("DELETE FROM company_proposal_files WHERE company_id = ?").run(current.id);
    if (tableExists(db, "company_proposals")) {
      db.prepare("DELETE FROM company_proposals WHERE company_id = ?").run(current.id);
    }
    if (tableExists(db, "company_proposal_imports")) {
      db.prepare("DELETE FROM company_proposal_imports WHERE company_id = ?").run(current.id);
    }
    db.prepare("DELETE FROM company_attachments WHERE company_id = ?").run(current.id);
    db.prepare("DELETE FROM companies WHERE id = ?").run(current.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "company.delete",
      targetType: "company",
      targetId: current.id,
      before,
      after: {
        name: current.name,
        status: "deleted",
        removedSites,
        keptSites,
      },
    });
  })();
  for (const row of attachments) unlinkAttachment(uploadDir, row.stored_name);
  return {
    id: current.id,
    name: current.name,
    deleted: true,
    removedSites,
    keptSites,
  };
}

export function companyDirectory(db) {
  const companies = db
    .prepare(
      `SELECT c.id, c.name, c.contact_name, c.phone, c.city, c.address, c.active,
              e.username AS owner_username, e.display_name AS owner_name
       FROM companies c
       JOIN employees e ON e.id = c.owner_id
       ORDER BY c.name COLLATE NOCASE`,
    )
    .all();
  const projects = db
    .prepare(
      `SELECT p.id, p.name, p.active, p.company_id, e.username AS owner_username
       FROM projects p
       LEFT JOIN employees e ON e.id = p.owner_id
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all();
  return { companies, projects };
}
