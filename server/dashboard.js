import { createProject, deleteProject, setWorkerAssignment } from "./accounts.js";
import { resolveTrade } from "./trades.js";
import { setPayRate } from "./agent.js";
import { attachmentsByCompany } from "./attachments.js";
import { adminActor, listAdminAudit, recordAdminAudit } from "./audit.js";
import {
  addCompanyProposal,
  assignProject,
  billRatesChanged,
  createCompany,
  currentBillRates,
  archiveCompany,
  deleteCompany,
  normalizeBillRates,
  requireOpenCompany,
  unarchiveCompany,
  removeCompanyProposal,
  setCompanyOwner,
  setProjectOwner,
  updateCompany,
} from "./companies.js";
import { siteCheck } from "./geofence.js";
import { hoursBetween } from "./hours.js";
import { summarizeWithLunch } from "./lunch.js";
import { denyUnlessSuperAdmin, hourlyRateProvided, isSuperAdmin } from "./roles.js";
import { projectLabel } from "./labels.js";
import { readMultipart } from "./multipart.js";
import {
  activeForemenByCompany,
  addCompanyForeman,
  inactiveForemenByCompany,
  reactivateCompanyForeman,
  removeCompanyForeman,
  setCompanyPortal,
  setForemanPin,
} from "./portal.js";
import { inspectProposal, previewProposal, PROPOSAL_MAX_BYTES, safeFilename } from "./proposal.js";
import { addDays, chicagoDate, todayChicago, weekEndingForInstant, weekStartMonday } from "./time.js";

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

/** Closed-punch weekly overtime for the current Monday–Sunday week. Open punches add nothing. */
function weeklyOvertimeByEmployee(db, now = new Date()) {
  const ending = weekEndingForInstant(now);
  const weekStart = weekStartMonday(ending);
  const rows = db
    .prepare(
      `SELECT id, employee_id, project_id, clock_in_at, clock_out_at, hours
       FROM punches
       WHERE clock_out_at IS NOT NULL
         AND clock_in_at >= ?
         AND clock_in_at < ?`,
    )
    .all(`${addDays(ending, -8)}T00:00:00.000Z`, `${addDays(ending, 2)}T00:00:00.000Z`);
  const byEmployee = new Map();
  for (const row of rows) {
    const date = chicagoDate(row.clock_in_at);
    if (date < weekStart || date > ending) continue;
    if (!byEmployee.has(row.employee_id)) byEmployee.set(row.employee_id, []);
    byEmployee.get(row.employee_id).push(row);
  }
  const overtime = new Map();
  for (const [employeeId, punches] of byEmployee) {
    overtime.set(employeeId, summarizeWithLunch(db, employeeId, punches, ending).overtime);
  }
  return overtime;
}

export function outNow(db, { scope, viewerId, now = new Date() }) {
  const weeklyOvertime = weeklyOvertimeByEmployee(db, now);
  const rows = db
    .prepare(
      `SELECT
         p.id AS punch_id,
         p.clock_in_at,
         p.in_status,
         p.in_lat,
         p.in_lng,
         p.in_address,
         e.id AS employee_id,
         e.display_name AS employee_name,
         pr.id AS project_id,
         pr.name AS project_name,
         pr.owner_id AS project_owner_id,
         pr.company_id,
         c.name AS company_name, c.address AS company_address, c.city AS company_city,
         c.site_lat, c.site_lng, c.geofence_radius_ft,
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
        projectName: projectLabel({
          name: row.project_name,
          companyName: row.company_name,
          companyAddress: row.company_address,
          companyCity: row.company_city,
        }),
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
      weeklyOvertime: weeklyOvertime.get(row.employee_id) || 0,
      longShift: Number.isFinite(elapsed) && elapsed > LONG_SHIFT_MS,
      location: {
        status: captured ? "captured" : "no_location",
        latitude: captured ? row.in_lat : null,
        longitude: captured ? row.in_lng : null,
        mapUrl: captured ? mapUrl(row.in_lat, row.in_lng) : null,
      },
      clockInAddress: row.in_address || "",
      siteCheck: siteCheck(
        captured ? { status: "captured", latitude: row.in_lat, longitude: row.in_lng } : null,
        row,
      ),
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

function siteOf(row, company) {
  return {
    id: row.id,
    name: row.name,
    label: projectLabel({
      name: row.name,
      companyName: company?.name || null,
      companyAddress: company?.address || null,
      companyCity: company?.city || null,
    }),
    active: row.active === 1,
    owner: ownerOf(row),
  };
}

export function companiesPage(db, { scope, viewerId, archived = false }) {
  const admins = db
    .prepare(
      `SELECT id, username, display_name AS name
       FROM employees
       WHERE role IN ('admin', 'superadmin') AND active = 1
       ORDER BY display_name COLLATE NOCASE, username`,
    )
    .all();
  const companyRows = db
    .prepare(
      `SELECT c.id, c.name, c.contact_name, c.phone, c.email, c.city, c.address, c.active, c.archived, c.owner_id,
              c.overtime_terms, c.portal_username, c.portal_active,
              c.site_lat, c.site_lng, c.geofence_radius_ft,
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

  const files = attachmentsByCompany(db);
  const foremenByCompany = activeForemenByCompany(db);
  const inactiveByCompany = inactiveForemenByCompany(db);
  const rateRows = db
    .prepare("SELECT company_id, trade, hourly_rate FROM company_bill_rates ORDER BY position")
    .all();
  const ratesByCompany = new Map();
  for (const row of rateRows) {
    const list = ratesByCompany.get(row.company_id) || [];
    list.push({ trade: row.trade, rate: row.hourly_rate });
    ratesByCompany.set(row.company_id, list);
  }
  const proposalsByCompany = new Map();
  const proposalRows = db
    .prepare(
      `SELECT id, company_id, filename, size_bytes, uploaded_by, created_at, central_time
       FROM company_proposal_files
       ORDER BY created_at DESC, id DESC`,
    )
    .all();
  for (const row of proposalRows) {
    const item = {
      id: row.id,
      filename: row.filename,
      sizeBytes: row.size_bytes,
      uploadedBy: row.uploaded_by,
      createdAt: row.created_at,
      centralTime: row.central_time,
    };
    const list = proposalsByCompany.get(row.company_id);
    if (list) list.push(item);
    else proposalsByCompany.set(row.company_id, [item]);
  }

  const mine = scope === "mine";
  const companies = [];
  for (const company of companyRows) {
    const ownsCompany = company.owner_id === viewerId;
    const sites = projectRows
      .filter((project) => project.company_id === company.id)
      .filter((project) => !mine || ownsCompany || project.owner_id === viewerId)
      .map((project) => siteOf(project, company));
    if (mine && !ownsCompany && sites.length === 0) continue;
    if (Boolean(company.archived) !== Boolean(archived)) continue;
    companies.push({
      id: company.id,
      name: company.name,
      contactName: company.contact_name,
      phone: company.phone,
      email: company.email || "",
      city: company.city,
      address: company.address,
      active: company.active === 1,
      archived: company.archived === 1,
      owner: { id: company.owner_id, name: company.owner_name, username: company.owner_username },
      portalUsername: company.portal_username || "",
      portalActive: company.portal_active === 1,
      foremen: foremenByCompany.get(company.id) || [],
      inactiveForemen: inactiveByCompany.get(company.id) || [],
      overtimeTerms: company.overtime_terms || "",
      siteLat: company.site_lat == null ? null : company.site_lat,
      siteLng: company.site_lng == null ? null : company.site_lng,
      geofenceRadiusFt: company.geofence_radius_ft == null ? null : company.geofence_radius_ft,
      billRates: ratesByCompany.get(company.id) || [],
      proposals: proposalsByCompany.get(company.id) || [],
      sites,
      attachments: files.get(company.id) || [],
    });
  }

  const unassigned = projectRows
    .filter((project) => !project.company_id)
    .filter((project) => !mine || project.owner_id === viewerId)
    .map((project) => siteOf(project, null));

  return {
    scope,
    viewerId,
    admins,
    allCompanies: companyRows.map((company) => ({
      id: company.id,
      name: company.name,
      archived: company.archived === 1,
    })),
    archived: Boolean(archived),
    companies,
    unassigned,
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
  const input = pick(body, [
    "name",
    "contactName",
    "phone",
    "email",
    "city",
    "address",
    "active",
    "ownerId",
    "overtimeTerms",
    "billRates",
    "siteLat",
    "siteLng",
    "geofenceRadiusFt",
  ]);
  if (!input.ownerId) input.ownerId = employee.id;
  if (!isSuperAdmin(employee.role) && normalizeBillRates(input.billRates).length) {
    denyUnlessSuperAdmin(employee);
  }
  return createCompany(db, input, adminActor(employee));
}

export function createJobSiteFromBody(db, employee, body) {
  const input = pick(body, ["companyId", "name", "address"]);
  const companyId = typeof input.companyId === "string" ? input.companyId.trim() : "";
  if (!companyId) fail(400, "Choose a company.");
  const company = requireOpenCompany(db, companyId);
  const name = typeof input.name === "string" ? input.name : "";
  const address = typeof input.address === "string" ? input.address : "";
  const siteName = (name.trim() || address.trim());
  if (!siteName) fail(400, "Enter a site name or address.");
  try {
    return createProject(db, {
      name: siteName,
      ownerId: company.owner_id || employee.id,
      companyId: company.id,
      actor: adminActor(employee),
    });
  } catch (error) {
    fail(400, error.message);
  }
}

export async function previewProposalFromUpload(db, employee, req) {
  const parsed = await readMultipart(req, { maxFileBytes: PROPOSAL_MAX_BYTES + 1 });
  const file = parsed.files.find((item) => item.field === "proposal") || parsed.files[0];
  if (!file) fail(400, "Choose a PDF or Word file (.docx).");
  const tooBig = file.truncated || file.buffer.length > PROPOSAL_MAX_BYTES;
  return previewProposal(db, employee, {
    filename: file.filename,
    buffer: tooBig ? Buffer.alloc(0) : file.buffer,
    tooBig,
  });
}

export async function addCompanyProposalFromUpload(db, employee, companyId, req) {
  const parsed = await readMultipart(req, { maxFileBytes: PROPOSAL_MAX_BYTES + 1 });
  const file = parsed.files.find((item) => item.field === "proposal") || parsed.files[0];
  if (!file) fail(400, "Choose a PDF or Word file (.docx).");
  if (file.truncated || file.buffer.length > PROPOSAL_MAX_BYTES) {
    fail(400, "The proposal must be 15 MB or smaller.");
  }
  return addCompanyProposal(db, companyId, { filename: file.filename, buffer: file.buffer }, adminActor(employee));
}

export function removeCompanyProposalFromBody(db, employee, companyId, proposalId) {
  return removeCompanyProposal(db, companyId, proposalId, adminActor(employee));
}

export async function createCompanyFromUpload(db, employee, req) {
  const parsed = await readMultipart(req, { maxFileBytes: PROPOSAL_MAX_BYTES + 1 });
  const file = parsed.files.find((item) => item.field === "proposal");
  let proposal = null;
  if (file) {
    const tooBig = file.truncated || file.buffer.length > PROPOSAL_MAX_BYTES;
    if (tooBig) {
      await previewProposal(db, employee, { filename: file.filename, buffer: Buffer.alloc(0), tooBig: true });
    }
    const inspected = inspectProposal(file.filename, file.buffer);
    if (!inspected.ok) {
      await previewProposal(db, employee, { filename: file.filename, buffer: file.buffer });
    }
    proposal = {
      filename: safeFilename(file.filename, inspected.kind === "pdf" ? "proposal.pdf" : "proposal.docx"),
      contentType: inspected.contentType,
      buffer: file.buffer,
    };
  }
  const fields = parsed.fields;
  let billRates = [];
  if (fields.billRates != null && fields.billRates !== "") {
    try {
      billRates = JSON.parse(fields.billRates);
    } catch {
      fail(400, "Invalid request.");
    }
  }
  const active =
    fields.active == null || fields.active === "" ? true : fields.active === "yes" || fields.active === "true";
  if (!isSuperAdmin(employee.role) && normalizeBillRates(billRates).length) {
    denyUnlessSuperAdmin(employee);
  }
  return createCompany(
    db,
    {
      name: fields.name,
      contactName: fields.contactName ?? "",
      phone: fields.phone ?? "",
      email: fields.email ?? "",
      city: fields.city ?? "",
      address: fields.address ?? "",
      ownerId: fields.ownerId || employee.id,
      active,
      overtimeTerms: fields.overtimeTerms ?? "",
      billRates,
      proposal,
      siteLat: fields.siteLat,
      siteLng: fields.siteLng,
      geofenceRadiusFt: fields.geofenceRadiusFt,
    },
    adminActor(employee),
  );
}

export function updateCompanyFromBody(db, employee, id, body) {
  const patch = pick(body, [
    "name",
    "contactName",
    "phone",
    "email",
    "city",
    "address",
    "active",
    "overtimeTerms",
    "billRates",
    "siteLat",
    "siteLng",
    "geofenceRadiusFt",
  ]);
  if (Object.keys(patch).length === 0) fail(400, "Nothing to change.");
  if (!isSuperAdmin(employee.role) && Object.hasOwn(patch, "billRates")) {
    const nextRates = normalizeBillRates(patch.billRates);
    if (billRatesChanged(currentBillRates(db, id), nextRates)) denyUnlessSuperAdmin(employee);
  }
  return updateCompany(db, id, patch, adminActor(employee));
}

export function setCompanyOwnerFromBody(db, employee, id, body) {
  const input = pick(body, ["ownerId"]);
  return setCompanyOwner(db, id, input.ownerId, adminActor(employee));
}

export function deleteCompanyFromBody(db, employee, id, body, uploadDir) {
  const input = pick(body, ["confirm"]);
  if (input.confirm !== true) fail(400, "Confirm permanent deletion.");
  return deleteCompany(db, id, adminActor(employee), { uploadDir });
}

export function archiveCompanyFromBody(db, employee, id, body) {
  const input = pick(body, ["confirm"]);
  if (input.confirm !== true) fail(400, "Confirm archive.");
  return archiveCompany(db, id, adminActor(employee));
}

export function unarchiveCompanyFromBody(db, employee, id) {
  return unarchiveCompany(db, id, adminActor(employee));
}

export function assignProjectFromBody(db, employee, projectId, body) {
  const input = pick(body, ["companyId"]);
  if (!Object.hasOwn(input, "companyId")) fail(400, "companyId is required.");
  if (input.companyId != null && (typeof input.companyId !== "string" || !input.companyId)) {
    fail(400, "companyId must be a company id or null.");
  }
  return assignProject(db, projectId, input.companyId ?? null, adminActor(employee));
}

export async function setCompanyPortalFromBody(db, employee, companyId, body) {
  const input = pick(body, ["username", "pin", "active"]);
  if (!Object.hasOwn(input, "active")) fail(400, "active must be true or false.");
  return setCompanyPortal(db, companyId, input, adminActor(employee));
}

export async function addCompanyForemanFromBody(db, employee, companyId, body) {
  const input = pick(body, ["name", "pin"]);
  return addCompanyForeman(db, companyId, input, adminActor(employee));
}

export function removeCompanyForemanFromBody(db, employee, companyId, foremanId) {
  return removeCompanyForeman(db, companyId, foremanId, adminActor(employee));
}

export async function reactivateCompanyForemanFromBody(db, employee, companyId, foremanId) {
  return reactivateCompanyForeman(db, companyId, foremanId, adminActor(employee));
}

export async function setForemanPinFromBody(db, employee, companyId, foremanId, body) {
  const input = pick(body, ["pin"]);
  return setForemanPin(db, companyId, foremanId, input.pin, adminActor(employee));
}

export function setProjectOwnerFromBody(db, employee, projectId, body) {
  const input = pick(body, ["ownerId"]);
  return setProjectOwner(db, projectId, input.ownerId, adminActor(employee));
}

/** Same writes as CLI delete-project. Punches and signed timesheets stay. */
export function deactivateJobSite(db, employee, projectId, body) {
  if (body != null) pick(body, []);
  const project = db.prepare("SELECT id, name FROM projects WHERE id = ?").get(projectId);
  if (!project) fail(404, "Job site not found.");
  try {
    deleteProject(db, project.name, adminActor(employee));
  } catch (error) {
    if (error.status) throw error;
    fail(400, error.message);
  }
  return { id: project.id, name: project.name, active: false };
}

function cleanNote(value) {
  if (typeof value !== "string") fail(400, "Notes must be text.");
  const note = value.replace(/\r\n/g, "\n").trim();
  if (note.length > 2000) fail(400, "Notes must be 2000 characters or fewer.");
  return note;
}

function workerNote(row, note = row.note || "") {
  return {
    id: row.id,
    username: row.username,
    name: row.display_name,
    active: row.active === 1,
    note,
  };
}

export function workerNotes(db) {
  const rows = db
    .prepare(
      `SELECT id, username, display_name, active, note
       FROM employees
       WHERE role = 'employee'
       ORDER BY display_name COLLATE NOCASE, username COLLATE NOCASE`,
    )
    .all();
  return { workers: rows.map((row) => workerNote(row)) };
}

export function setWorkerNoteFromBody(db, employee, id, body) {
  const input = pick(body, ["note"]);
  if (!Object.hasOwn(input, "note")) fail(400, "Notes must be text.");
  const note = cleanNote(input.note);
  const row = db
    .prepare("SELECT id, username, display_name, role, active, note FROM employees WHERE id = ?")
    .get(id);
  if (!row || row.role !== "employee") fail(400, "Worker not found.");
  const beforeNote = row.note || "";
  if (beforeNote !== note) {
    db.transaction(() => {
      db.prepare("UPDATE employees SET note = ? WHERE id = ?").run(note, row.id);
      recordAdminAudit(db, {
        actor: adminActor(employee),
        action: "employee.note",
        targetType: "employee",
        targetId: row.id,
        before: { name: row.display_name, username: row.username, note: beforeNote },
        after: { name: row.display_name, username: row.username, note },
      });
    })();
  }
  return workerNote(row, note);
}

function currentHourlyRate(db, employeeId, day) {
  const row = db
    .prepare(
      `SELECT hourly_rate FROM pay_rates
       WHERE employee_id = ? AND effective_date <= ?
       ORDER BY effective_date DESC, created_at DESC
       LIMIT 1`,
    )
    .get(employeeId, day);
  return row ? row.hourly_rate : null;
}

export function assignmentPage(db, now = new Date()) {
  const today = todayChicago(now);
  const weeklyOvertime = weeklyOvertimeByEmployee(db, now);
  const workers = db
    .prepare(
      `SELECT e.id, e.username, e.display_name AS name, e.assigned_project_id AS project_id, e.company_id,
              e.assigned_foreman AS foreman, e.in_house_foreman, e.trade, p.name AS project_name, p.active AS project_active,
              p.company_id AS project_company_id,
              (
                SELECT r.hourly_rate FROM pay_rates r
                WHERE r.employee_id = e.id AND r.effective_date <= ?
                ORDER BY r.effective_date DESC, r.created_at DESC
                LIMIT 1
              ) AS hourly_rate
       FROM employees e
       LEFT JOIN projects p ON p.id = e.assigned_project_id
       WHERE e.role = 'employee' AND e.active = 1
       ORDER BY e.display_name COLLATE NOCASE, e.username`,
    )
    .all(today);
  const projects = db
    .prepare(
      `SELECT p.id, p.name, p.company_id, c.name AS company_name, c.address AS company_address, c.city AS company_city
       FROM projects p
       LEFT JOIN companies c ON c.id = p.company_id
       WHERE p.active = 1
       ORDER BY p.name COLLATE NOCASE`,
    )
    .all();
  return {
    workers: workers.map((worker) => ({
      id: worker.id,
      username: worker.username,
      name: worker.name,
      trade: worker.trade || "",
      companyId: worker.company_id || worker.project_company_id || null,
      projectId: worker.project_id,
      projectName: worker.project_name,
      projectActive: worker.project_active == null ? null : worker.project_active === 1,
      foreman: worker.foreman || "",
      hourlyRate: worker.hourly_rate == null ? null : worker.hourly_rate,
      weeklyOvertime: weeklyOvertime.get(worker.id) || 0,
      inHouseForeman: worker.in_house_foreman === 1,
    })),
    projects: projects.map((project) => ({
      id: project.id,
      name: project.name,
      companyId: project.company_id || null,
      label: projectLabel({
        name: project.name,
        companyName: project.company_name || null,
        companyAddress: project.company_address || null,
        companyCity: project.company_city || null,
      }),
    })),
  };
}

export function setWorkerAssignmentFromBody(db, employee, workerId, body) {
  const input = pick(body, ["projectId", "foreman", "inHouseForeman"]);
  if (!Object.hasOwn(input, "projectId")) fail(400, "projectId is required.");
  if (!Object.hasOwn(input, "foreman")) fail(400, "foreman is required.");
  if (input.projectId != null && typeof input.projectId !== "string") {
    fail(400, "projectId must be a project id or null.");
  }
  if (Object.hasOwn(input, "inHouseForeman") && typeof input.inHouseForeman !== "boolean") {
    fail(400, "inHouseForeman must be true or false.");
  }
  const saved = setWorkerAssignment(db, workerId, input, adminActor(employee));
  if (input.projectId) {
    const project = db.prepare("SELECT company_id FROM projects WHERE id = ?").get(input.projectId);
    if (project?.company_id) db.prepare("UPDATE employees SET company_id = ? WHERE id = ?").run(project.company_id, workerId);
  }
  return saved;
}

export function placeWorkerFromBody(db, employee, workerId, body, now = new Date()) {
  const input = pick(body, ["companyId", "projectId", "trade", "tradeOther", "hourlyRate", "foreman", "inHouseForeman"]);
  const worker = db
    .prepare("SELECT id, display_name, role, active, company_id, assigned_foreman, in_house_foreman, trade FROM employees WHERE id = ?")
    .get(workerId);
  if (!worker || worker.role !== "employee" || worker.active !== 1) fail(404, "Worker not found.");
  const companyId = typeof input.companyId === "string" ? input.companyId.trim() : "";
  if (companyId) {
    const company = db.prepare("SELECT id, archived FROM companies WHERE id = ?").get(companyId);
    if (!company) fail(400, "Company not found.");
    if (company.archived === 1 && worker.company_id !== companyId) fail(400, "That company is archived.");
  }
  let projectId = typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (projectId) {
    const project = db.prepare("SELECT id, company_id, active FROM projects WHERE id = ?").get(projectId);
    if (!project || project.active !== 1) fail(400, "Choose an active job site.");
    if (companyId && project.company_id !== companyId) fail(400, "Choose a job site for that company.");
  } else {
    projectId = null;
  }
  if (Object.hasOwn(input, "trade") || Object.hasOwn(input, "tradeOther")) {
    const trade = input.trade ? resolveTrade(input.trade, input.tradeOther).label : "";
    db.prepare("UPDATE employees SET trade = ? WHERE id = ?").run(trade, workerId);
  }
  db.prepare("UPDATE employees SET company_id = ? WHERE id = ?").run(companyId || null, workerId);
  const assignment = setWorkerAssignment(
    db,
    workerId,
    {
      projectId,
      foreman: typeof input.foreman === "string" ? input.foreman : worker.assigned_foreman || "",
      inHouseForeman: typeof input.inHouseForeman === "boolean" ? input.inHouseForeman : worker.in_house_foreman === 1,
    },
    adminActor(employee),
  );
  let hourlyRate = currentHourlyRate(db, workerId, todayChicago(now));
  if (hourlyRateProvided(input.hourlyRate)) {
    const nextRate = typeof input.hourlyRate === "string" ? Number(String(input.hourlyRate).trim()) : input.hourlyRate;
    if (Number(hourlyRate) !== Number(nextRate)) {
      if (!isSuperAdmin(employee.role)) denyUnlessSuperAdmin(employee);
      hourlyRate = setWorkerPayRateFromBody(db, employee, workerId, { hourlyRate: input.hourlyRate }, now).hourlyRate;
    }
  }
  return {
    ...assignment,
    companyId: companyId || null,
    trade: db.prepare("SELECT trade FROM employees WHERE id = ?").get(workerId)?.trade || "",
    hourlyRate,
  };
}

export function setWorkerPayRateFromBody(db, employee, workerId, body, now = new Date()) {
  denyUnlessSuperAdmin(employee);
  const input = pick(body, ["hourlyRate"]);
  if (!Object.hasOwn(input, "hourlyRate") || input.hourlyRate == null || input.hourlyRate === "") {
    fail(400, "Enter an hourly rate.");
  }
  const hourlyRate = typeof input.hourlyRate === "string" ? Number(input.hourlyRate.trim()) : input.hourlyRate;
  if (typeof hourlyRate !== "number" || !Number.isFinite(hourlyRate)) {
    fail(400, "Enter an hourly rate greater than 0 and at most 500.");
  }
  const effectiveDate = todayChicago(now);
  const person = db.prepare("SELECT id, username, display_name FROM employees WHERE id = ?").get(workerId);
  const beforeRate = person ? currentHourlyRate(db, person.id, effectiveDate) : null;
  let saved;
  try {
    saved = setPayRate(db, { employee: workerId, hourlyRate, effectiveDate });
  } catch (error) {
    if (error?.status === 400 && String(error.message).startsWith("hourlyRate")) {
      fail(400, "Enter an hourly rate greater than 0 and at most 500.");
    }
    throw error;
  }
  recordAdminAudit(db, {
    actor: adminActor(employee),
    action: "employee.set_pay_rate",
    targetType: "employee",
    targetId: saved.employeeId,
    before: {
      name: person?.display_name ?? null,
      username: person?.username ?? null,
      hourlyRate: beforeRate,
    },
    after: {
      name: person?.display_name ?? null,
      username: person?.username ?? null,
      hourlyRate: saved.hourlyRate,
    },
  });
  return { hourlyRate: saved.hourlyRate, effectiveDate: saved.effectiveDate };
}
