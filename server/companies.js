import crypto from "node:crypto";
import { cleanName, normalizeUsername } from "./accounts.js";
import { recordAdminAudit } from "./audit.js";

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

function asBool(value, label) {
  if (typeof value !== "boolean") fail(400, `${label} must be true or false.`);
  return value;
}

function reservedName(name) {
  if (name.toLowerCase() === "unassigned") {
    fail(400, 'Company name "Unassigned" is reserved.');
  }
}

export function requireActiveAdmin(db, ownerId) {
  if (typeof ownerId !== "string" || !ownerId.trim()) {
    fail(400, "Owner is required and must be an active admin.");
  }
  const row = db
    .prepare("SELECT id, username, display_name AS name, role, active FROM employees WHERE id = ?")
    .get(ownerId.trim());
  if (!row || row.role !== "admin" || row.active !== 1) fail(400, "Owner must be an active admin.");
  return row;
}

export function adminIdByUsername(db, username) {
  const normalized = normalizeUsername(username);
  if (!normalized) fail(400, "Owner is required and must be an active admin username.");
  const row = db
    .prepare("SELECT id, role, active FROM employees WHERE username = ?")
    .get(normalized);
  if (!row || row.role !== "admin" || row.active !== 1) {
    fail(400, `No active admin with username ${normalized}.`);
  }
  return row.id;
}

export function parseBillRate(value) {
  if (value == null || value === "") return null;
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") fail(400, "Bill rate must be a dollar amount.");
  const cleaned = text.trim();
  if (!cleaned) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    fail(400, "Bill rate must be a dollar amount with at most two decimal places.");
  }
  const amount = Number(cleaned);
  if (amount > 10000) fail(400, "Bill rate must be between 0 and 10000.");
  return amount;
}

function rateOrNull(value) {
  return value == null ? null : value;
}

function companySnapshot(row) {
  return {
    id: row.id,
    name: row.name,
    contactName: row.contact_name,
    phone: row.phone,
    city: row.city,
    address: row.address,
    active: row.active === 1,
    ownerId: row.owner_id,
    billRate: rateOrNull(row.bill_rate),
  };
}

function projectSnapshot(row) {
  return {
    id: row.id,
    name: row.name,
    active: row.active === 1,
    companyId: row.company_id ?? null,
    ownerId: row.owner_id ?? null,
    billRate: rateOrNull(row.bill_rate),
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
  const city = cleanOptional(input?.city, "City", 80);
  const address = cleanOptional(input?.address, "Address", 200);
  const active = input?.active == null ? true : asBool(input.active, "Active");
  const owner = requireActiveAdmin(db, input?.ownerId);
  const clash = db.prepare("SELECT id FROM companies WHERE name = ?").get(name);
  if (clash) fail(400, `Company "${name}" already exists.`);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const after = {
    id,
    name,
    contactName,
    phone,
    city,
    address,
    active,
    ownerId: owner.id,
    billRate: null,
  };
  db.transaction(() => {
    db.prepare(
      `INSERT INTO companies (
         id, name, contact_name, phone, city, address, active, owner_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, name, contactName, phone, city, address, active ? 1 : 0, owner.id, now, now);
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
    city: patch?.city == null ? current.city : cleanOptional(patch.city, "City", 80),
    address: patch?.address == null ? current.address : cleanOptional(patch.address, "Address", 200),
    active: patch?.active == null ? current.active === 1 : asBool(patch.active, "Active"),
    billRate: patch?.billRate === undefined ? rateOrNull(current.bill_rate) : parseBillRate(patch.billRate),
  };
  reservedName(next.name);
  if (next.name.toLowerCase() !== current.name.toLowerCase()) {
    const clash = db.prepare("SELECT id FROM companies WHERE name = ?").get(next.name);
    if (clash) fail(400, `Company "${next.name}" already exists.`);
  }
  const before = companySnapshot(current);
  const after = { ...before, ...next, ownerId: current.owner_id };
  if (same(before, after)) return after;
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE companies
       SET name = ?, contact_name = ?, phone = ?, city = ?, address = ?, active = ?, bill_rate = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      next.name,
      next.contactName,
      next.phone,
      next.city,
      next.address,
      next.active ? 1 : 0,
      next.billRate,
      now,
      current.id,
    );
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
  const before = companySnapshot(current);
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
  return db.prepare("SELECT id, name, active, company_id, owner_id, bill_rate FROM projects WHERE id = ?").get(id) || null;
}

export function assignProject(db, projectId, companyId, actor) {
  const project = loadProject(db, projectId);
  if (!project) fail(404, "Project not found.");
  if (companyId != null) {
    const company = getCompany(db, companyId);
    if (!company) fail(400, "Company not found.");
  }
  const before = projectSnapshot(project);
  const after = { ...before, companyId: companyId ?? null };
  if (same(before, after)) return after;
  db.transaction(() => {
    db.prepare("UPDATE projects SET company_id = ? WHERE id = ?").run(after.companyId, project.id);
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

export function setProjectBillRate(db, projectId, billRate, actor) {
  const project = loadProject(db, projectId);
  if (!project) fail(404, "Project not found.");
  const rate = parseBillRate(billRate);
  const before = projectSnapshot(project);
  const after = { ...before, billRate: rate };
  if (same(before, after)) return after;
  db.transaction(() => {
    db.prepare("UPDATE projects SET bill_rate = ? WHERE id = ?").run(rate, project.id);
    recordAdminAudit(db, {
      actor: actorOf(actor),
      action: "project.set_bill_rate",
      targetType: "project",
      targetId: project.id,
      before,
      after,
    });
  })();
  return after;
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
