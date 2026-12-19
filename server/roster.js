import { adminActor, centralStamp, recordAdminAudit } from "./audit.js";
import { assertHourlyRate, createEmployee, deactivateEmployee, reactivateEmployee } from "./accounts.js";
import { viewW9 } from "./existing-employee.js";
import { listWorkerDocuments } from "./documents.js";
import { mailboxJobLabel } from "./mailbox.js";
import { chicagoDate, weekEndingForInstant } from "./time.js";

const NOTE_MAX = 2000;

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

function hourlyRateFromBody(value) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
      fail(400, "Pay rate must be a dollar amount greater than 0 and at most 500.");
    }
    value = Number(trimmed);
  }
  try {
    return assertHourlyRate(value);
  } catch (error) {
    fail(400, error.message);
  }
}

function roundHours(value) {
  return Math.round(Number(value) * 100) / 100;
}

/**
 * A job is one job site in one Monday–Sunday week (week ending Sunday, Central Time)
 * where this worker has punch hours greater than zero, or a timesheet with hours
 * greater than zero. The same site and week count once. Punch hours win when both exist.
 */
function collectJobs(db) {
  const byEmployee = new Map();
  function slot(employeeId, projectId, week, meta) {
    if (!employeeId || !projectId || !week) return null;
    if (!byEmployee.has(employeeId)) byEmployee.set(employeeId, new Map());
    const jobs = byEmployee.get(employeeId);
    const key = `${projectId}\n${week}`;
    if (!jobs.has(key)) {
      jobs.set(key, {
        projectId,
        projectName: meta.projectName || "Job site",
        companyName: meta.companyName || null,
        weekEnding: week,
        hours: 0,
        sawPunchHours: false,
      });
    }
    const job = jobs.get(key);
    if (meta.projectName) job.projectName = meta.projectName;
    if (meta.companyName) job.companyName = meta.companyName;
    return job;
  }

  const punches = db
    .prepare(
      `SELECT p.employee_id, p.project_id, p.hours, p.clock_in_at,
              pr.name AS project_name, c.name AS company_name
       FROM punches p
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN companies c ON c.id = pr.company_id`,
    )
    .all();
  for (const row of punches) {
    if (!(Number(row.hours) > 0)) continue;
    const job = slot(row.employee_id, row.project_id, weekEndingForInstant(row.clock_in_at), {
      projectName: row.project_name,
      companyName: row.company_name,
    });
    if (!job) continue;
    job.hours = roundHours(job.hours + Number(row.hours));
    job.sawPunchHours = true;
  }

  const sheets = db
    .prepare(
      `SELECT t.employee_id, t.project_id, t.week_ending, t.total_hours,
              pr.name AS project_name, c.name AS company_name
       FROM timesheets t
       JOIN projects pr ON pr.id = t.project_id
       LEFT JOIN companies c ON c.id = pr.company_id`,
    )
    .all();
  for (const row of sheets) {
    if (!(Number(row.total_hours) > 0)) continue;
    const job = slot(row.employee_id, row.project_id, row.week_ending, {
      projectName: row.project_name,
      companyName: row.company_name,
    });
    if (!job || job.sawPunchHours) continue;
    job.hours = roundHours(row.total_hours);
  }
  return byEmployee;
}

function listedJobs(byEmployee, employeeId) {
  const jobs = byEmployee.get(employeeId);
  if (!jobs) return [];
  return [...jobs.values()]
    .map((job) => ({
      projectId: job.projectId,
      projectName: job.projectName,
      companyName: job.companyName,
      weekEnding: job.weekEnding,
      hours: job.hours,
    }))
    .sort((a, b) => {
      if (a.weekEnding !== b.weekEnding) return b.weekEnding < a.weekEnding ? -1 : 1;
      return a.projectName.localeCompare(b.projectName, "en", { sensitivity: "base" });
    });
}

export function jobCounts(db) {
  const counts = new Map();
  for (const [id, jobs] of collectJobs(db)) counts.set(id, jobs.size);
  return counts;
}

function workerQuery(db) {
  const today = chicagoDate(new Date());
  return db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.username, e.active, e.company_id,
              e.ssn_last4_ciphertext,
              (
                SELECT a.phone FROM applications a
                WHERE a.hired_employee_id = e.id OR a.pending_employee_id = e.id
                ORDER BY a.created_at DESC
                LIMIT 1
              ) AS phone,
              e.assigned_project_id,
              c.name AS company_name,
              p.name AS site_name,
              sc.name AS site_company_name,
              sc.address AS site_address,
              sc.city AS site_city,
              CASE WHEN hp.id IS NULL THEN 0 ELSE 1 END AS has_packet,
              (
                SELECT pr.hourly_rate
                FROM pay_rates pr
                WHERE pr.employee_id = e.id AND pr.effective_date <= ?
                ORDER BY pr.effective_date DESC, pr.created_at DESC, pr.id DESC
                LIMIT 1
              ) AS hourly_rate
       FROM employees e
       LEFT JOIN companies c ON c.id = e.company_id
       LEFT JOIN projects p ON p.id = e.assigned_project_id
       LEFT JOIN companies sc ON sc.id = p.company_id
       LEFT JOIN new_hire_packets hp ON hp.employee_id = e.id
       WHERE e.role = 'employee' AND e.pending_approval = 0
       ORDER BY e.display_name COLLATE NOCASE, e.username`,
    )
    .all(today);
}

function mapWorker(row, counts) {
  const siteLabel = row.site_name
    ? mailboxJobLabel({
        name: row.site_name,
        companyName: row.site_company_name || row.company_name || "",
        companyAddress: row.site_address || "",
        companyCity: row.site_city || "",
      })
    : null;
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    companyId: row.company_id ?? null,
    companyName: row.company_name ?? null,
    projectId: row.assigned_project_id ?? null,
    siteLabel,
    hasPacket: row.has_packet === 1,
    hourlyRate: row.hourly_rate ?? null,
    active: row.active === 1,
    jobCount: counts.get(row.id) || 0,
    phone: row.phone || "",
    hasLast4: Boolean(row.ssn_last4_ciphertext),
  };
}

function notesFor(db, employeeId) {
  return db
    .prepare(
      `SELECT id, author, body, created_at, central_time
       FROM worker_notes
       WHERE employee_id = ?
       ORDER BY id DESC`,
    )
    .all(employeeId)
    .map((row) => ({
      id: row.id,
      author: row.author,
      body: row.body,
      createdAt: row.created_at,
      centralTime: row.central_time,
    }));
}

export function rosterPage(db) {
  const counts = jobCounts(db);
  const companies = db
    .prepare("SELECT id, name, active FROM companies ORDER BY name COLLATE NOCASE")
    .all()
    .map((company) => ({
      id: company.id,
      name: company.name,
      active: company.active === 1,
    }));
  return {
    workers: workerQuery(db).map((row) => mapWorker(row, counts)),
    companies,
  };
}

export function workerProfile(db, employeeId) {
  const row = workerQuery(db).find((worker) => worker.id === employeeId);
  if (!row) fail(404, "Worker not found.");
  const jobs = listedJobs(collectJobs(db), row.id);
  return {
    ...mapWorker(row, new Map([[row.id, jobs.length]])),
    jobs,
    notes: notesFor(db, row.id),
    w9: viewW9(db, row.id),
    documents: listWorkerDocuments(db, row.id),
  };
}

export async function createRosterWorker(db, employee, body) {
  const input = pick(body, ["name", "username", "pin", "companyId", "hourlyRate", "active"]);
  if (typeof input.name !== "string" || !input.name.trim()) fail(400, "Name is required.");
  if (typeof input.username !== "string" || !input.username.trim()) fail(400, "Username is required.");
  if (typeof input.pin !== "string" || !input.pin) fail(400, "PIN is required.");
  if (typeof input.companyId !== "string" || !input.companyId.trim()) fail(400, "Company is required.");
  if (typeof input.active !== "boolean") fail(400, "Status must be active or deactivated.");
  const hourlyRate = hourlyRateFromBody(input.hourlyRate);
  const company = db.prepare("SELECT id FROM companies WHERE id = ?").get(input.companyId.trim());
  if (!company) fail(400, "Company not found.");
  try {
    const created = await createEmployee(db, {
      username: input.username,
      name: input.name,
      pin: input.pin,
      role: "employee",
      actor: adminActor(employee),
      companyId: company.id,
      hourlyRate,
      effectiveDate: chicagoDate(new Date()),
      active: input.active,
    });
    return workerProfile(db, created.id);
  } catch (error) {
    if (error.status) throw error;
    fail(400, error.message);
  }
}

function noExtraFields(body) {
  if (body == null) return;
  pick(body, []);
}

function workerById(db, employeeId) {
  const worker = db
    .prepare("SELECT id, username, display_name, role FROM employees WHERE id = ?")
    .get(employeeId);
  if (!worker || worker.role !== "employee") fail(404, "Worker not found.");
  return worker;
}

function workerStatus(worker, active) {
  return { id: worker.id, username: worker.username, name: worker.display_name, active };
}

/** Same writes as CLI deactivate-employee: inactive, deactivated_at, sessions cancelled, activity logged. */
export function deactivateRosterWorker(db, employee, employeeId, body) {
  noExtraFields(body);
  const worker = workerById(db, employeeId);
  try {
    deactivateEmployee(db, worker.username, adminActor(employee));
  } catch (error) {
    if (error.status) throw error;
    fail(400, error.message);
  }
  return workerStatus(worker, false);
}

/** Turns the worker's account back on with a new PIN. Old sessions stay cancelled. */
export async function reactivateRosterWorker(db, employee, employeeId, body) {
  noExtraFields(body);
  const worker = workerById(db, employeeId);
  try {
    const revived = await reactivateEmployee(db, worker.username, adminActor(employee));
    return { ...workerStatus(worker, true), pin: revived.pin };
  } catch (error) {
    if (error.status) throw error;
    fail(400, error.message);
  }
}

export function addWorkerNote(db, employee, employeeId, body) {
  const input = pick(body, ["body"]);
  if (typeof input.body !== "string") fail(400, "Note is required.");
  const text = input.body.replace(/\r\n/g, "\n").trim();
  if (!text) fail(400, "Note is required.");
  if (text.length > NOTE_MAX) fail(400, `Note must be ${NOTE_MAX} characters or fewer.`);
  const worker = db.prepare("SELECT id, display_name, role FROM employees WHERE id = ?").get(employeeId);
  if (!worker || worker.role !== "employee") fail(404, "Worker not found.");
  const now = new Date();
  const actor = adminActor(employee).slice(0, 200);
  const note = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO worker_notes (employee_id, author, body, created_at, central_time)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(worker.id, actor, text, now.toISOString(), centralStamp(now));
    recordAdminAudit(db, {
      actor,
      action: "employee.note",
      targetType: "employee",
      targetId: worker.id,
      before: null,
      after: { name: worker.display_name, note: text },
    });
    return {
      id: Number(info.lastInsertRowid),
      author: actor,
      body: text,
      createdAt: now.toISOString(),
      centralTime: centralStamp(now),
    };
  })();
  return note;
}
