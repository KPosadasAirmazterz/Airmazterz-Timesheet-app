import { adminActor, listAdminAudit } from "./audit.js";
import { assertHourlyRate, createEmployee } from "./accounts.js";
import {
  assignProject,
  createCompany,
  setCompanyOwner,
  setProjectOwner,
  updateCompany,
} from "./companies.js";
import { hoursBetween } from "./hours.js";
import { chicagoDate } from "./time.js";

const LONG_SHIFT_MS = 12 * 60 * 60 * 1000;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function scopeFrom(value) {
  if (value == null || value === "" || value === "mine") return "mine";
  if (value === "all") return "all";
  fail(400, "Scope must be mine or all.");
}

export function readScope(req) {
  const raw = req.query?.scope;
  if (Array.isArray(raw)) fail(400, "Scope must be mine or all.");
  return scopeFrom(typeof raw === "string" ? raw : undefined);
}

function pick(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Invalid request.");
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length) fail(400, `Unknown field: ${extra[0]}`);
  return body;
}

export function centralClockLabel(instant) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h12",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  const period = String(parts.dayPeriod || "")
    .replace(/\s/g, "")
    .toUpperCase();
  return `${parts.weekday}, ${parts.month} ${parts.day}, ${parts.hour}:${parts.minute} ${period} CT`;
}

function mapUrl(latitude, longitude) {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

export function outNow(db, { scope, viewerId, now = new Date() }) {
  const rows = db
    .prepare(
      `SELECT
         p.id AS punch_id,
         p.clock_in_at,
         p.in_status,
         p.in_lat,
         p.in_lng,
         e.id AS employee_id,
         e.display_name AS employee_name,
         pr.id AS project_id,
         pr.name AS project_name,
         pr.owner_id AS project_owner_id,
         pr.company_id,
         c.name AS company_name,
         c.owner_id AS company_owner_id
       FROM punches p
       JOIN employees e ON e.id = p.employee_id
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE p.clock_out_at IS NULL
       ORDER BY e.display_name COLLATE NOCASE, p.clock_in_at`,
    )
    .all();

  const nowMs = now.getTime();
  const visible = rows.filter((row) => {
    if (scope !== "mine") return true;
    return row.project_owner_id === viewerId || row.company_owner_id === viewerId;
  });

  const groups = new Map();
  for (const row of visible) {
    const companyKey = row.company_id || "";
    if (!groups.has(companyKey)) {
      groups.set(companyKey, {
        companyId: row.company_id || null,
        companyName: row.company_name || "Unassigned",
        sites: new Map(),
      });
    }
    const group = groups.get(companyKey);
    if (!group.sites.has(row.project_id)) {
      group.sites.set(row.project_id, {
        projectId: row.project_id,
        projectName: row.project_name,
        workers: [],
      });
    }
    const elapsed = nowMs - new Date(row.clock_in_at).getTime();
    const captured = row.in_status === "captured" && row.in_lat != null && row.in_lng != null;
    group.sites.get(row.project_id).workers.push({
      punchId: row.punch_id,
      employeeId: row.employee_id,
      name: row.employee_name,
      clockInAt: row.clock_in_at,
      clockInCentral: centralClockLabel(row.clock_in_at),
      hoursSoFar: hoursBetween(row.clock_in_at, now.toISOString()),
      longShift: Number.isFinite(elapsed) && elapsed > LONG_SHIFT_MS,
      location: {
        status: captured ? "captured" : "no_location",
        latitude: captured ? row.in_lat : null,
        longitude: captured ? row.in_lng : null,
        mapUrl: captured ? mapUrl(row.in_lat, row.in_lng) : null,
      },
    });
  }

  const list = [...groups.values()]
    .map((group) => ({
      companyId: group.companyId,
      companyName: group.companyName,
      sites: [...group.sites.values()].sort((a, b) =>
        a.projectName.localeCompare(b.projectName, "en", { sensitivity: "base" }),
      ),
    }))
    .sort((a, b) => {
      if (a.companyId == null && b.companyId != null) return 1;
      if (a.companyId != null && b.companyId == null) return -1;
      return a.companyName.localeCompare(b.companyName, "en", { sensitivity: "base" });
    });

  let openCount = 0;
  let longCount = 0;
  for (const group of list) {
    for (const site of group.sites) {
      for (const worker of site.workers) {
        openCount += 1;
        if (worker.longShift) longCount += 1;
      }
    }
  }

  return {
    scope,
    asOf: now.toISOString(),
    asOfCentral: centralClockLabel(now),
    timeZone: "America/Chicago",
    openCount,
    longCount,
    groups: list,
  };
}

function ownerOf(row) {
  if (!row.owner_id) return null;
  return { id: row.owner_id, name: row.owner_name, username: row.owner_username };
}

function siteOf(row, workersByProject) {
  const workers = workersByProject.get(row.id) || [];
  return {
    id: row.id,
    name: row.name,
    active: row.active === 1,
    owner: ownerOf(row),
    workers,
    employeeCount: workers.length,
  };
}

function loadWorkers(db) {
  const today = chicagoDate(new Date());
  return db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.username, e.project_id,
              p.name AS project_name, p.owner_id AS project_owner_id,
              c.id AS company_id, c.name AS company_name, c.owner_id AS company_owner_id,
              (
                SELECT pr.hourly_rate
                FROM pay_rates pr
                WHERE pr.employee_id = e.id AND pr.effective_date <= ?
                ORDER BY pr.effective_date DESC, pr.created_at DESC, pr.id DESC
                LIMIT 1
              ) AS hourly_rate
       FROM employees e
       LEFT JOIN projects p ON p.id = e.project_id
       LEFT JOIN companies c ON c.id = p.company_id
       WHERE e.role = 'employee' AND e.active = 1
       ORDER BY e.display_name COLLATE NOCASE, e.username`,
    )
    .all(today);
}

function workerVisible(row, scope, viewerId) {
  if (scope !== "mine") return true;
  return row.project_owner_id === viewerId || row.company_owner_id === viewerId;
}

function mapWorker(row) {
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    projectId: row.project_id ?? null,
    projectName: row.project_name ?? null,
    companyId: row.company_id ?? null,
    companyName: row.company_name ?? null,
    hourlyRate: row.hourly_rate ?? null,
  };
}

export function companiesPage(db, { scope, viewerId }) {
  const admins = db
    .prepare(
      `SELECT id, username, display_name AS name
       FROM employees
       WHERE role = 'admin' AND active = 1
       ORDER BY display_name COLLATE NOCASE, username`,
    )
    .all();
  const companyRows = db
    .prepare(
      `SELECT c.id, c.name, c.contact_name, c.phone, c.city, c.address, c.active, c.owner_id,
              e.display_name AS owner_name, e.username AS owner_username
       FROM companies c
       JOIN employees e ON e.id = c.owner_id
       ORDER BY c.name COLLATE NOCASE`,
    )
    .all();
  const projectRows = db
    .prepare(
      `SELECT p.id, p.name, p.active, p.company_id, p.owner_id,
              e.display_name AS owner_name, e.username AS owner_username
       FROM projects p
       LEFT JOIN employees e ON e.id = p.owner_id
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all();

  const mine = scope === "mine";
  const visibleWorkers = loadWorkers(db).filter((row) => workerVisible(row, scope, viewerId));
  const workersByProject = new Map();
  for (const row of visibleWorkers) {
    if (!row.project_id) continue;
    if (!workersByProject.has(row.project_id)) workersByProject.set(row.project_id, []);
    workersByProject.get(row.project_id).push(mapWorker(row));
  }
  const companies = [];
  for (const company of companyRows) {
    const ownsCompany = company.owner_id === viewerId;
    const sites = projectRows
      .filter((project) => project.company_id === company.id)
      .filter((project) => !mine || ownsCompany || project.owner_id === viewerId)
      .map((project) => siteOf(project, workersByProject));
    if (mine && !ownsCompany && sites.length === 0) continue;
    const employeeCount = sites.reduce((total, site) => total + site.employeeCount, 0);
    companies.push({
      id: company.id,
      name: company.name,
      contactName: company.contact_name,
      phone: company.phone,
      city: company.city,
      address: company.address,
      active: company.active === 1,
      owner: { id: company.owner_id, name: company.owner_name, username: company.owner_username },
      employeeCount,
      sites,
    });
  }

  const unassigned = projectRows
    .filter((project) => !project.company_id)
    .filter((project) => !mine || project.owner_id === viewerId)
    .map((project) => siteOf(project, workersByProject));

  return {
    scope,
    viewerId,
    admins,
    allCompanies: companyRows.map((company) => ({ id: company.id, name: company.name })),
    companies,
    unassigned,
    employees: visibleWorkers.map(mapWorker),
    employeeCount: visibleWorkers.length,
  };
}

function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function activityFeed(db, limit) {
  return {
    entries: listAdminAudit(db, limit).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      centralTime: row.central_time,
      actor: row.actor,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      before: parseJson(row.before_json),
      after: parseJson(row.after_json),
    })),
  };
}

export function createCompanyFromBody(db, employee, body) {
  const input = pick(body, ["name", "contactName", "phone", "city", "address", "active", "ownerId"]);
  return createCompany(db, input, adminActor(employee));
}

export function updateCompanyFromBody(db, employee, id, body) {
  const patch = pick(body, ["name", "contactName", "phone", "city", "address", "active"]);
  if (Object.keys(patch).length === 0) fail(400, "Nothing to change.");
  return updateCompany(db, id, patch, adminActor(employee));
}

export function setCompanyOwnerFromBody(db, employee, id, body) {
  const input = pick(body, ["ownerId"]);
  return setCompanyOwner(db, id, input.ownerId, adminActor(employee));
}

export function assignProjectFromBody(db, employee, projectId, body) {
  const input = pick(body, ["companyId"]);
  if (!Object.hasOwn(input, "companyId")) fail(400, "companyId is required.");
  if (input.companyId != null && (typeof input.companyId !== "string" || !input.companyId)) {
    fail(400, "companyId must be a company id or null.");
  }
  return assignProject(db, projectId, input.companyId ?? null, adminActor(employee));
}

export function setProjectOwnerFromBody(db, employee, projectId, body) {
  const input = pick(body, ["ownerId"]);
  return setProjectOwner(db, projectId, input.ownerId, adminActor(employee));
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

export async function createEmployeeFromBody(db, employee, body) {
  const input = pick(body, ["name", "username", "pin", "projectId", "hourlyRate"]);
  if (typeof input.name !== "string" || !input.name.trim()) fail(400, "Name is required.");
  if (typeof input.username !== "string" || !input.username.trim()) fail(400, "Username is required.");
  if (typeof input.pin !== "string" || !input.pin) fail(400, "PIN is required.");
  if (typeof input.projectId !== "string" || !input.projectId.trim()) fail(400, "Job site is required.");
  const hourlyRate = hourlyRateFromBody(input.hourlyRate);
  try {
    return await createEmployee(db, {
      username: input.username,
      name: input.name,
      pin: input.pin,
      role: "employee",
      actor: adminActor(employee),
      projectId: input.projectId.trim(),
      hourlyRate,
      effectiveDate: chicagoDate(new Date()),
    });
  } catch (error) {
    if (error.status) throw error;
    fail(400, error.message);
  }
}
