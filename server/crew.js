import crypto from "node:crypto";
import { adminActor, recordAdminAudit } from "./audit.js";
import { syncLegacySiteAssignments } from "./db.js";
import { mailboxJobLabel } from "./mailbox.js";
import { todayChicago } from "./time.js";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function pick(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Invalid request.");
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length) fail(400, `Unknown field: ${extra[0]}`);
  return body;
}

function cleanRate(value) {
  if (value == null || value === "") return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
      fail(400, "Enter an hourly rate greater than 0 and at most 500.");
    }
    value = Number(trimmed);
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(400, "Enter an hourly rate greater than 0 and at most 500.");
  }
  const cents = Math.round(value * 100);
  if (Math.abs(value * 100 - cents) > 1e-6 || cents <= 0 || cents > 50000) {
    fail(400, "Enter an hourly rate greater than 0 and at most 500.");
  }
  return cents / 100;
}

function cleanUnit(value) {
  if (value == null || value === "") return "per hour";
  if (typeof value !== "string") fail(400, "Unit must be text.");
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return "per hour";
  if (cleaned.length > 40) fail(400, "Unit must be 40 characters or fewer.");
  return cleaned;
}

function sameMoney(left, right) {
  if (left == null || right == null) return left == null && right == null;
  return Math.round(Number(left) * 100) === Math.round(Number(right) * 100);
}

export function formatRateText(hourlyRate, unit) {
  if (hourlyRate == null) return "No pay rate";
  return `$${Number(hourlyRate).toFixed(2)} ${unit || "per hour"}`;
}

/**
 * Default pay_rates plus the project override in effect on `day`.
 * A null override amount means the default applies from that day forward.
 * Rows are insert-only. The latest effective_date on or before `day` wins.
 */
export function loadPayRates(db, day) {
  const defaults = new Map();
  const defaultRows = db
    .prepare(
      `SELECT employee_id, hourly_rate FROM pay_rates
       WHERE effective_date <= ?
       ORDER BY employee_id, effective_date DESC, created_at DESC, id DESC`,
    )
    .all(day);
  for (const row of defaultRows) {
    if (!defaults.has(row.employee_id)) defaults.set(row.employee_id, row.hourly_rate);
  }
  const overrides = new Map();
  const overrideRows = db
    .prepare(
      `SELECT employee_id, project_id, hourly_rate, unit_label FROM project_pay_rates
       WHERE effective_date <= ?
       ORDER BY employee_id, project_id, effective_date DESC, created_at DESC, id DESC`,
    )
    .all(day);
  for (const row of overrideRows) {
    const key = `${row.employee_id}\0${row.project_id}`;
    if (!overrides.has(key)) {
      overrides.set(key, {
        hourlyRate: row.hourly_rate,
        unit: row.unit_label || "per hour",
      });
    }
  }
  return { defaults, overrides };
}

export function effectiveRate(rates, employeeId, projectId) {
  const override = rates.overrides.get(`${employeeId}\0${projectId}`);
  if (override && override.hourlyRate != null) {
    return { hourlyRate: override.hourlyRate, unit: override.unit || "per hour", usesDefault: false };
  }
  const fallback = rates.defaults.has(employeeId) ? rates.defaults.get(employeeId) : null;
  return { hourlyRate: fallback, unit: "per hour", usesDefault: true };
}

export function resolvePayRate(rates, employeeId, projectId) {
  return effectiveRate(rates, employeeId, projectId).hourlyRate;
}

function compareText(left, right) {
  return String(left || "").localeCompare(String(right || ""), "en", { sensitivity: "base" });
}

function labelsForCompany(company, projects) {
  const sites = projects
    .filter((project) => project.company_id === company.id)
    .sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
  const raw = sites.map((site) =>
    mailboxJobLabel({
      name: site.name,
      companyName: company.name,
      companyAddress: company.address || "",
      companyCity: company.city || "",
    }),
  );
  const counts = new Map();
  for (const label of raw) counts.set(label, (counts.get(label) || 0) + 1);
  const seen = new Map();
  const map = new Map();
  sites.forEach((site, index) => {
    let label = raw[index] || site.name;
    if ((counts.get(raw[index]) || 0) > 1) {
      const n = (seen.get(raw[index]) || 0) + 1;
      seen.set(raw[index], n);
      label = `${raw[index]} (${n})`;
    }
    map.set(site.id, label);
  });
  return map;
}

function crewIndex(db, now = new Date()) {
  syncLegacySiteAssignments(db);
  const today = todayChicago(now);
  const rates = loadPayRates(db, today);
  const companies = db.prepare("SELECT id, name, address, city FROM companies").all();
  const projects = db
    .prepare(
      `SELECT p.id, p.name, p.active, p.company_id,
              c.name AS company_name, c.address AS company_address, c.city AS company_city
       FROM projects p
       LEFT JOIN companies c ON c.id = p.company_id`,
    )
    .all();
  const workers = db
    .prepare(
      `SELECT id, display_name AS name, username, active
       FROM employees
       WHERE role = 'employee'
       ORDER BY display_name COLLATE NOCASE, username COLLATE NOCASE`,
    )
    .all();
  const links = db.prepare("SELECT employee_id, project_id, created_at FROM worker_site_assignments").all();
  const projectById = new Map();
  for (const company of companies) {
    const labels = labelsForCompany(company, projects);
    for (const project of projects) {
      if (project.company_id !== company.id) continue;
      projectById.set(project.id, { ...project, label: labels.get(project.id) || project.name });
    }
  }
  for (const project of projects) {
    if (projectById.has(project.id)) continue;
    projectById.set(project.id, {
      ...project,
      label:
        mailboxJobLabel({
          name: project.name,
          companyName: project.company_name || "",
          companyAddress: project.company_address || "",
          companyCity: project.company_city || "",
        }) || project.name,
    });
  }
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  return { today, rates, projects, workers, links, projectById, workerById };
}

function siteView(rates, employeeId, project) {
  const rate = effectiveRate(rates, employeeId, project.id);
  return {
    projectId: project.id,
    companyId: project.company_id || null,
    label: project.label,
    hourlyRate: rate.hourlyRate,
    unit: rate.unit,
    rateText: formatRateText(rate.hourlyRate, rate.unit),
    usesDefault: rate.usesDefault,
  };
}

function sitesForWorker(index, employeeId) {
  return index.links
    .filter((link) => link.employee_id === employeeId)
    .map((link) => {
      const project = index.projectById.get(link.project_id);
      if (!project) return null;
      return siteView(index.rates, employeeId, project);
    })
    .filter(Boolean)
    .sort((a, b) => compareText(a.label, b.label) || compareText(a.projectId, b.projectId));
}

function crewForCompany(index, company) {
  const companyProjects = [...index.projectById.values()].filter((project) => project.company_id === company.id);
  const sites = companyProjects
    .filter((project) => project.active === 1)
    .map((project) => ({ id: project.id, label: project.label, active: true }))
    .sort((a, b) => compareText(a.label, b.label) || compareText(a.id, b.id));
  const companyLinks = index.links.filter((link) => index.projectById.get(link.project_id)?.company_id === company.id);
  const bySite = [];
  const byWorker = [];
  const siteBucket = new Map();
  const workerBucket = new Map();
  for (const link of companyLinks) {
    const project = index.projectById.get(link.project_id);
    const worker = index.workerById.get(link.employee_id);
    const rate = effectiveRate(index.rates, link.employee_id, project.id);
    const person = {
      id: link.employee_id,
      name: worker?.name || "Worker",
      hourlyRate: rate.hourlyRate,
      unit: rate.unit,
      rateText: formatRateText(rate.hourlyRate, rate.unit),
      usesDefault: rate.usesDefault,
    };
    if (!siteBucket.has(project.id)) {
      const bucket = { projectId: project.id, label: project.label, workers: [] };
      siteBucket.set(project.id, bucket);
      bySite.push(bucket);
    }
    siteBucket.get(project.id).workers.push(person);
    if (!workerBucket.has(link.employee_id)) {
      const bucket = { id: link.employee_id, name: person.name, sites: [] };
      workerBucket.set(link.employee_id, bucket);
      byWorker.push(bucket);
    }
    workerBucket.get(link.employee_id).sites.push({
      projectId: project.id,
      label: project.label,
      hourlyRate: rate.hourlyRate,
      unit: rate.unit,
      rateText: person.rateText,
      usesDefault: rate.usesDefault,
    });
  }
  bySite.sort((a, b) => compareText(a.label, b.label) || compareText(a.projectId, b.projectId));
  for (const site of bySite) {
    site.workers.sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
  }
  byWorker.sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id));
  for (const worker of byWorker) {
    worker.sites.sort((a, b) => compareText(a.label, b.label) || compareText(a.projectId, b.projectId));
  }
  return {
    workerCount: new Set(companyLinks.map((link) => link.employee_id)).size,
    sites,
    bySite,
    byWorker,
  };
}

export function attachCompanyCrew(db, companies, now = new Date()) {
  const index = crewIndex(db, now);
  for (const company of companies) {
    const crew = crewForCompany(index, company);
    company.workerCount = crew.workerCount;
    company.crew = {
      sites: crew.sites,
      bySite: crew.bySite,
      byWorker: crew.byWorker,
    };
  }
  return index.workers
    .filter((worker) => worker.active === 1)
    .map((worker) => {
      const sites = sitesForWorker(index, worker.id);
      return {
        id: worker.id,
        name: worker.name,
        username: worker.username,
        hourlyRate: index.rates.defaults.has(worker.id) ? index.rates.defaults.get(worker.id) : null,
        available: sites.length === 0,
        sites,
      };
    });
}

export function sitesByEmployee(db, now = new Date()) {
  const index = crewIndex(db, now);
  const map = new Map();
  for (const worker of index.workers) map.set(worker.id, sitesForWorker(index, worker.id));
  return map;
}

function companyCrewState(db, companyId, now) {
  const company = db.prepare("SELECT id, name, address, city FROM companies WHERE id = ?").get(companyId);
  if (!company) fail(404, "Company not found.");
  const index = crewIndex(db, now);
  const crew = crewForCompany(index, company);
  return {
    companyId: company.id,
    workerCount: crew.workerCount,
    crew: { sites: crew.sites, bySite: crew.bySite, byWorker: crew.byWorker },
  };
}

/**
 * Keeps the single assigned project in the crew table when the older
 * one-project screen saves it. Other job sites on the worker stay.
 */
export function noteLegacyAssignment(db, employeeId, projectId, now = new Date()) {
  if (!employeeId || !projectId) return;
  db.prepare("DELETE FROM worker_site_removals WHERE employee_id = ? AND project_id = ?").run(employeeId, projectId);
  db.prepare(
    `INSERT INTO worker_site_assignments (employee_id, project_id, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT (employee_id, project_id) DO NOTHING`,
  ).run(employeeId, projectId, now.toISOString());
}

function readAssignment(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) fail(400, "Invalid request.");
  const extra = Object.keys(item).filter((key) => !["workerId", "projectId", "hourlyRate", "unit"].includes(key));
  if (extra.length) fail(400, `Unknown field: ${extra[0]}`);
  if (typeof item.workerId !== "string" || !item.workerId) fail(400, "Choose a worker.");
  if (typeof item.projectId !== "string" || !item.projectId) fail(400, "Choose a job site.");
  if (!Object.hasOwn(item, "hourlyRate")) fail(400, "Enter an hourly rate.");
  return {
    workerId: item.workerId,
    projectId: item.projectId,
    hourlyRate: cleanRate(item.hourlyRate),
    unit: cleanUnit(item.unit),
  };
}

function writeProjectRate(db, employeeId, projectId, hourlyRate, unit, today, now) {
  const current = db
    .prepare(
      `SELECT hourly_rate, unit_label FROM project_pay_rates
       WHERE employee_id = ? AND project_id = ? AND effective_date <= ?
       ORDER BY effective_date DESC, created_at DESC, id DESC
       LIMIT 1`,
    )
    .get(employeeId, projectId, today);
  if (hourlyRate == null) {
    if (!current || current.hourly_rate == null) return;
  } else if (
    current &&
    current.hourly_rate != null &&
    sameMoney(current.hourly_rate, hourlyRate) &&
    (current.unit_label || "per hour") === unit
  ) {
    return;
  }
  db.prepare(
    `INSERT INTO project_pay_rates (
       id, employee_id, project_id, hourly_rate, unit_label, effective_date, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, hourlyRate, unit, today, now.toISOString());
}

export function assignCrew(db, companyId, body, actor, now = new Date()) {
  const input = pick(body, ["assignments"]);
  if (!Array.isArray(input.assignments) || input.assignments.length === 0) fail(400, "Choose a worker.");
  const company = db.prepare("SELECT id, name, address, city FROM companies WHERE id = ?").get(companyId);
  if (!company) fail(404, "Company not found.");
  const assignments = input.assignments.map(readAssignment);
  const today = todayChicago(now);
  const createdAt = now.toISOString();
  db.transaction(() => {
    for (const item of assignments) {
      const worker = db
        .prepare("SELECT id, display_name, role, active FROM employees WHERE id = ?")
        .get(item.workerId);
      if (!worker || worker.role !== "employee") fail(400, "Worker not found.");
      if (worker.active !== 1) fail(400, "That worker is deactivated.");
      const project = db
        .prepare("SELECT id, name, active, company_id FROM projects WHERE id = ?")
        .get(item.projectId);
      if (!project || project.company_id !== company.id) fail(400, "Choose a job site for that company.");
      if (project.active !== 1) fail(400, "Choose an active job site.");
      db.prepare("DELETE FROM worker_site_removals WHERE employee_id = ? AND project_id = ?").run(worker.id, project.id);
      db.prepare(
        `INSERT INTO worker_site_assignments (employee_id, project_id, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT (employee_id, project_id) DO NOTHING`,
      ).run(worker.id, project.id, createdAt);
      writeProjectRate(db, worker.id, project.id, item.hourlyRate, item.unit, today, now);
      const label = mailboxJobLabel({
        name: project.name,
        companyName: company.name,
        companyAddress: company.address || "",
        companyCity: company.city || "",
      });
      recordAdminAudit(db, {
        actor: actor || "cli",
        action: "crew.assign",
        targetType: "employee",
        targetId: worker.id,
        before: null,
        after: {
          name: worker.display_name,
          projectName: label,
          hourlyRate: item.hourlyRate,
          unit: item.unit,
        },
        now,
      });
    }
  })();
  return companyCrewState(db, company.id, now);
}

export function removeCrew(db, companyId, body, actor, now = new Date()) {
  const input = pick(body, ["workerId", "projectId"]);
  if (typeof input.workerId !== "string" || !input.workerId) fail(400, "Choose a worker.");
  if (typeof input.projectId !== "string" || !input.projectId) fail(400, "Choose a job site.");
  const company = db.prepare("SELECT id, name, address, city FROM companies WHERE id = ?").get(companyId);
  if (!company) fail(404, "Company not found.");
  const worker = db
    .prepare("SELECT id, display_name, role FROM employees WHERE id = ?")
    .get(input.workerId);
  if (!worker || worker.role !== "employee") fail(400, "Worker not found.");
  const project = db
    .prepare("SELECT id, name, company_id FROM projects WHERE id = ?")
    .get(input.projectId);
  if (!project || project.company_id !== company.id) fail(400, "Choose a job site for that company.");
  const existing = db
    .prepare("SELECT 1 AS ok FROM worker_site_assignments WHERE employee_id = ? AND project_id = ?")
    .get(worker.id, project.id);
  if (!existing) fail(404, "That assignment was not found.");
  const label = mailboxJobLabel({
    name: project.name,
    companyName: company.name,
    companyAddress: company.address || "",
    companyCity: company.city || "",
  });
  db.transaction(() => {
    db.prepare("DELETE FROM worker_site_assignments WHERE employee_id = ? AND project_id = ?").run(worker.id, project.id);
    db.prepare(
      `INSERT INTO worker_site_removals (employee_id, project_id, removed_at)
       VALUES (?, ?, ?)
       ON CONFLICT (employee_id, project_id) DO UPDATE SET removed_at = excluded.removed_at`,
    ).run(worker.id, project.id, now.toISOString());
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "crew.remove",
      targetType: "employee",
      targetId: worker.id,
      before: { name: worker.display_name, projectName: label },
      after: { name: worker.display_name, projectName: label, status: "removed" },
      now,
    });
  })();
  return companyCrewState(db, company.id, now);
}

export function assignCrewFromBody(db, employee, companyId, body, now = new Date()) {
  return assignCrew(db, companyId, body, adminActor(employee), now);
}

export function removeCrewFromBody(db, employee, companyId, body, now = new Date()) {
  return removeCrew(db, companyId, body, adminActor(employee), now);
}
