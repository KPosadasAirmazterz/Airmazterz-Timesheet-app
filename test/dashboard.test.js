import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { centralClockLabel, outNow } from "../server/dashboard.js";

const repoRoot = path.resolve(".");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-admin-"));
}

async function start() {
  const dir = tempDir();
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    dbPath,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function request(base, urlPath, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(base + urlPath, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { response, data, text };
}

function cli(dbPath, args) {
  return execFileSync(process.execPath, ["server/cli.js", ...args], {
    cwd: repoRoot,
    env: { ...process.env, DB_PATH: dbPath },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function insertOpenPunch(db, { employeeId, projectId, clockIn, status = "captured", lat = null, lng = null }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at
     ) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    clockIn,
    status,
    lat,
    lng,
    lat == null ? null : 12,
    clockIn,
  );
}

const MAIN_SCHEMA = `
  CREATE TABLE employees (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('employee', 'admin')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL
  );
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL
  );
  CREATE TABLE punches (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES employees(id),
    project_id TEXT NOT NULL REFERENCES projects(id),
    clock_in_at TEXT NOT NULL,
    clock_out_at TEXT,
    hours REAL,
    in_status TEXT NOT NULL CHECK (in_status IN ('captured', 'no_location')),
    in_reason TEXT,
    in_lat REAL,
    in_lng REAL,
    in_accuracy REAL,
    in_captured_at TEXT,
    out_status TEXT CHECK (out_status IS NULL OR out_status IN ('captured', 'no_location')),
    out_reason TEXT,
    out_lat REAL,
    out_lng REAL,
    out_accuracy REAL,
    out_captured_at TEXT,
    original_clock_in_at TEXT,
    original_clock_out_at TEXT,
    correction_reason TEXT,
    corrected_at TEXT
  );
  CREATE TABLE timesheets (
    id TEXT PRIMARY KEY,
    employee_id TEXT NOT NULL REFERENCES employees(id),
    project_id TEXT NOT NULL REFERENCES projects(id),
    week_ending TEXT NOT NULL,
    foreman TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    signature TEXT NOT NULL,
    signature_date TEXT NOT NULL,
    date_submitted TEXT NOT NULL,
    regular_hours REAL NOT NULL,
    overtime_hours REAL NOT NULL,
    total_hours REAL NOT NULL,
    days_json TEXT NOT NULL,
    submitted_at TEXT NOT NULL,
    UNIQUE (employee_id, project_id, week_ending)
  );
`;

test("an existing database gains companies and an append-only audit log without losing rows", async () => {
  const dir = tempDir();
  const dbPath = path.join(dir, "legacy.sqlite");
  const legacy = new Database(dbPath);
  legacy.exec(MAIN_SCHEMA);
  legacy.prepare(
    `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
     VALUES ('emp-1', 'keep.me', 'Keep Me', 'hash', 'employee', 1, '2026-01-01T00:00:00.000Z')`,
  ).run();
  legacy.prepare(
    `INSERT INTO projects (id, name, active, created_at)
     VALUES ('proj-1', 'Legacy Yard', 1, '2026-01-01T00:00:00.000Z')`,
  ).run();
  legacy.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, in_lat, in_lng
     ) VALUES ('punch-1', 'emp-1', 'proj-1', '2026-12-01T15:00:00.000Z', '2026-12-01T23:00:00.000Z', 8, 'captured', 32.7, -96.8)`,
  ).run();
  legacy.prepare(
    `INSERT INTO timesheets (
       id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
       date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
     ) VALUES (
       'sheet-1', 'emp-1', 'proj-1', '2026-12-06', 'Alex', 'Legacy gate note', 'Alex', '2026-12-06',
       '2026-12-06', 8, 0, 8, '[]', '2026-12-06T00:00:00.000Z'
     )`,
  ).run();
  legacy.close();

  const db = openDatabase(dbPath);
  try {
    const project = db.prepare("SELECT name, company_id, owner_id FROM projects WHERE id = 'proj-1'").get();
    assert.equal(project.name, "Legacy Yard");
    assert.equal(project.company_id, null);
    assert.equal(project.owner_id, null);
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = 'punch-1'").get().hours, 8);
    assert.equal(db.prepare("SELECT foreman FROM timesheets WHERE id = 'sheet-1'").get().foreman, "Alex");
    assert.equal(db.prepare("SELECT notes FROM timesheets WHERE id = 'sheet-1'").get().notes, "Legacy gate note");
    assert.equal(db.prepare("SELECT display_name FROM employees WHERE id = 'emp-1'").get().display_name, "Keep Me");
    const employeeColumns = db.prepare("PRAGMA table_info(employees)").all().map((column) => column.name);
    assert.ok(employeeColumns.includes("note"));
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = 'emp-1'").get().note, "");
    assert.ok(employeeColumns.includes("assigned_project_id"));
    assert.ok(employeeColumns.includes("assigned_foreman"));
    const kept = db.prepare("SELECT assigned_project_id, assigned_foreman FROM employees WHERE id = 'emp-1'").get();
    assert.equal(kept.assigned_project_id, null);
    assert.equal(kept.assigned_foreman, null);
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = 'sheet-1'").get().approved_at, null);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'timesheet_flags'").get());
    const columns = db.prepare("PRAGMA table_info(projects)").all().map((column) => column.name);
    assert.ok(columns.includes("company_id"));
    assert.ok(columns.includes("owner_id"));
    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'admin_audit' ORDER BY name")
      .all()
      .map((row) => row.name);
    assert.deepEqual(triggers, ["admin_audit_no_delete", "admin_audit_no_update"]);

    db.prepare(
      `INSERT INTO admin_audit (created_at, central_time, actor, action, target_type, target_id, before_json, after_json)
       VALUES ('2026-12-11T00:00:00.000Z', '2026-12-10 18:00:00 CT', 'cli', 'company.create', 'company', 'co-1', NULL, '{}')`,
    ).run();
    assert.throws(() => db.prepare("UPDATE admin_audit SET actor = 'tampered' WHERE action = 'company.create'").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM admin_audit").run(), /append-only/);
    assert.equal(db.prepare("SELECT actor FROM admin_audit").get().actor, "cli");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_attachments").get().n, 0);
    db.prepare(
      `INSERT INTO companies (
         id, name, contact_name, phone, city, address, active, owner_id, created_at, updated_at
       ) VALUES ('co-legacy', 'Legacy Co', '', '', '', '', 1, 'emp-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO company_attachments (
         id, company_id, stored_name, original_name, content_type, size_bytes, uploaded_by, uploaded_at, central_time
       ) VALUES (
         'att-1', 'co-legacy', '11111111-1111-4111-8111-111111111111.pdf', 'legacy.pdf',
         'application/pdf', 4, 'Keep Me (keep.me)', '2026-01-02T00:00:00.000Z', '2026-01-01 18:00:00 CT'
       )`,
    ).run();
  } finally {
    db.close();
  }

  const again = openDatabase(dbPath);
  try {
    const triggers = again.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'admin_audit'").get();
    assert.equal(triggers.n, 2);
    assert.equal(again.prepare("SELECT name FROM projects WHERE id = 'proj-1'").get().name, "Legacy Yard");
    assert.equal(again.prepare("SELECT display_name FROM employees WHERE id = 'emp-1'").get().display_name, "Keep Me");
    assert.equal(again.prepare("SELECT name FROM companies WHERE id = 'co-legacy'").get().name, "Legacy Co");
    assert.equal(again.prepare("SELECT email FROM companies WHERE id = 'co-legacy'").get().email, "");
    assert.equal(again.prepare("SELECT original_name FROM company_attachments WHERE id = 'att-1'").get().original_name, "legacy.pdf");
    assert.equal(again.prepare("SELECT hours FROM punches WHERE id = 'punch-1'").get().hours, 8);
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cli company commands write an append-only audit row and require an owner", async () => {
  const dir = tempDir();
  const dbPath = path.join(dir, "cli.sqlite");
  openDatabase(dbPath).close();
  try {
    assert.throws(() => cli(dbPath, ["create-project", "--name", "TEST Spare Site"]), /owning admin/);
    cli(dbPath, ["create-admin", "--username", "test.admin", "--name", "Test Admin", "--password", "correct-horse"]);
    cli(dbPath, ["create-admin", "--username", "test.owner", "--name", "Test Owner", "--password", "correct-horse"]);
    cli(dbPath, ["create-employee", "--username", "test.worker", "--name", "Test Worker", "--pin", "246810"]);
    cli(dbPath, [
      "create-company",
      "--name",
      "TEST Co",
      "--owner",
      "test.admin",
      "--contact",
      "Pat Lee",
      "--phone",
      "214-555-0100",
      "--city",
      "Dallas",
      "--address",
      "100 Main St",
    ]);
    assert.throws(
      () => cli(dbPath, ["create-company", "--name", "test co", "--owner", "test.admin"]),
      /already exists/,
    );
    assert.throws(
      () => cli(dbPath, ["create-company", "--name", "Unassigned", "--owner", "test.admin"]),
      /reserved/,
    );
    cli(dbPath, ["create-project", "--name", "TEST North Lot", "--owner", "test.admin", "--company", "TEST Co"]);
    cli(dbPath, ["create-project", "--name", "TEST Spare Site", "--owner", "test.admin"]);
    cli(dbPath, ["assign-project", "--project", "TEST Spare Site", "--company", "TEST Co"]);
    cli(dbPath, ["assign-project", "--project", "TEST Spare Site", "--company", "Unassigned"]);
    cli(dbPath, ["set-project-owner", "--project", "TEST Spare Site", "--owner", "test.owner"]);
    cli(dbPath, ["update-company", "--name", "test co", "--city", "Fort Worth", "--phone", "214-555-0199"]);
    cli(dbPath, ["set-company-owner", "--company", "TEST Co", "--owner", "test.owner"]);
    cli(dbPath, ["deactivate-employee", "--username", "test.worker"]);

    const listed = cli(dbPath, ["list-companies"]);
    assert.match(listed, /TEST Co/);
    assert.match(listed, /Fort Worth/);
    assert.match(listed, /Unassigned/);
    assert.match(listed, /TEST Spare Site/);

    const db = openDatabase(dbPath);
    try {
      const audit = db.prepare("SELECT actor, action FROM admin_audit ORDER BY id").all();
      assert.equal(audit.every((row) => row.actor === "cli"), true);
      const actions = audit.map((row) => row.action);
      for (const action of [
        "admin.create",
        "employee.create",
        "company.create",
        "project.create",
        "project.assign",
        "project.set_owner",
        "company.update",
        "company.set_owner",
        "employee.deactivate",
      ]) {
        assert.ok(actions.includes(action), action);
      }
      const blob = JSON.stringify(audit);
      assert.equal(blob.includes("correct-horse"), false);
      assert.equal(blob.includes("$2"), false);
      const id = db.prepare("SELECT id FROM admin_audit LIMIT 1").get().id;
      assert.throws(() => db.prepare("UPDATE admin_audit SET action = 'nope' WHERE id = ?").run(id), /append-only/);
      assert.throws(() => db.prepare("DELETE FROM admin_audit WHERE id = ?").run(id), /append-only/);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit").get().n, audit.length);

      const retired = cli(dbPath, ["delete-employee", "--username", "test.owner"]);
      assert.match(retired, /Hours and timesheets were kept/);
      assert.equal(db.prepare("SELECT active FROM employees WHERE username = 'test.owner'").get().active, 0);
      assert.equal(
        db.prepare("SELECT COUNT(*) AS n FROM companies WHERE name = 'TEST Co'").get().n,
        1,
      );
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("admin dashboard APIs are admin-only and group open punches", async () => {
  assert.equal(centralClockLabel("2026-12-11T15:00:00.000Z"), "Fri, Dec 11, 9:00 AM CT");
  const harness = await start();
  const { db, base } = harness;
  const now = new Date("2026-12-11T18:00:00.000Z");
  try {
    const northAdmin = await createEmployee(db, {
      username: "test.admin",
      name: "Test Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const southAdmin = await createEmployee(db, {
      username: "test.owner",
      name: "Test Owner",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "test.worker", name: "Test Worker", pin: "246810" });
    const late = await createEmployee(db, { username: "test.late", name: "Test Worker Late", pin: "135790" });
    const southWorker = await createEmployee(db, { username: "test.south", name: "Test Worker South", pin: "135791" });
    const north = createProject(db, { name: "TEST North Lot", ownerId: northAdmin.id });
    const night = createProject(db, { name: "TEST Night Site", ownerId: northAdmin.id });
    const south = createProject(db, { name: "TEST South Yard", ownerId: southAdmin.id });
    const spare = createProject(db, { name: "TEST Spare Site" });

    const northLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.admin", pin: "correct-horse" },
    });
    const token = northLogin.data.token;
    const created = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: {
        name: "TEST Co",
        contactName: "Pat Lee",
        phone: "214-555-0100",
        city: "Dallas",
        address: "100 Main St",
        ownerId: northAdmin.id,
        active: true,
      },
    });
    assert.equal(created.response.status, 201);
    const other = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "test co", ownerId: southAdmin.id },
    });
    assert.equal(other.response.status, 400);
    const southCo = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "TEST Co South", ownerId: southAdmin.id, city: "Houston" },
    });
    assert.equal(southCo.response.status, 201);

    for (const [project, companyId] of [
      [north, created.data.id],
      [night, created.data.id],
      [south, southCo.data.id],
    ]) {
      const moved = await request(base, `/api/admin/projects/${project.id}/company`, {
        method: "POST",
        token,
        body: { companyId },
      });
      assert.equal(moved.response.status, 200, project.name);
    }

    insertOpenPunch(db, {
      employeeId: worker.id,
      projectId: north.id,
      clockIn: "2026-12-11T16:30:00.000Z",
      status: "no_location",
    });
    insertOpenPunch(db, {
      employeeId: late.id,
      projectId: night.id,
      clockIn: "2026-12-11T05:00:00.000Z",
      status: "captured",
      lat: 32.7767,
      lng: -96.797,
    });
    insertOpenPunch(db, {
      employeeId: southWorker.id,
      projectId: south.id,
      clockIn: "2026-12-11T16:00:00.000Z",
      status: "captured",
      lat: 29.76,
      lng: -95.37,
    });
    insertOpenPunch(db, {
      employeeId: worker.id,
      projectId: spare.id,
      clockIn: "2026-12-11T06:00:00.000Z",
      status: "captured",
      lat: 0,
      lng: 0,
    });

    const mine = outNow(db, { scope: "mine", viewerId: northAdmin.id, now });
    assert.equal(mine.scope, "mine");
    assert.equal(mine.timeZone, "America/Chicago");
    const mineNames = mine.groups.map((group) => group.companyName);
    assert.deepEqual(mineNames, ["TEST Co"]);
    const nightWorker = mine.groups[0].sites.find((site) => site.projectName.includes("TEST Night Site")).workers[0];
    assert.equal(nightWorker.name, "Test Worker Late");
    assert.equal(nightWorker.longShift, true);
    assert.equal(nightWorker.hoursSoFar, 13);
    assert.equal(nightWorker.clockInCentral, "Thu, Dec 10, 11:00 PM CT");
    assert.equal(nightWorker.location.mapUrl, "https://www.google.com/maps?q=32.7767,-96.797");
    const recent = mine.groups[0].sites.find((site) => site.projectName.includes("TEST North Lot")).workers[0];
    assert.equal(recent.longShift, false);
    assert.equal(recent.location.status, "no_location");
    assert.equal(recent.location.mapUrl, null);
    assert.equal(JSON.stringify(mine).includes("TEST Co South"), false);
    assert.equal(JSON.stringify(mine).includes("TEST Spare Site"), false);

    const exact = outNow(db, { scope: "all", viewerId: northAdmin.id, now });
    const spareWorker = exact.groups.find((group) => group.companyName === "Unassigned").sites[0].workers[0];
    assert.equal(spareWorker.longShift, false);
    assert.equal(spareWorker.hoursSoFar, 12);
    assert.equal(spareWorker.location.mapUrl, "https://www.google.com/maps?q=0,0");
    assert.ok(exact.groups.some((group) => group.companyName === "TEST Co South"));

    const anon = await request(base, "/api/admin/out");
    assert.equal(anon.response.status, 401);
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.worker", pin: "246810" },
    });
    for (const urlPath of ["/api/admin/out", "/api/admin/companies", "/api/admin/activity", "/api/admin/assignments"]) {
      const denied = await request(base, urlPath, { token: crewLogin.data.token });
      assert.equal(denied.response.status, 403, urlPath);
      assert.equal(denied.data.error, "Administrator login required.");
      assert.equal(JSON.stringify(denied.data).includes("TEST Co"), false);
    }
    const deniedWrite = await request(base, "/api/admin/companies", {
      method: "POST",
      token: crewLogin.data.token,
      body: { name: "Nope", ownerId: northAdmin.id },
    });
    assert.equal(deniedWrite.response.status, 403);

    const httpMine = await request(base, "/api/admin/out?scope=mine", { token });
    assert.equal(httpMine.response.status, 200);
    assert.equal(httpMine.data.groups.some((group) => group.companyName === "TEST Co South"), false);
    const httpAll = await request(base, "/api/admin/out?scope=all", { token });
    assert.equal(httpAll.data.groups.some((group) => group.companyName === "TEST Co South"), true);
    const badScope = await request(base, "/api/admin/out?scope=secret", { token });
    assert.equal(badScope.response.status, 400);

    const companies = await request(base, "/api/admin/companies?scope=mine", { token });
    assert.deepEqual(companies.data.companies.map((company) => company.name), ["TEST Co"]);
    assert.equal(companies.data.unassigned.length, 0);
    const allCompanies = await request(base, "/api/admin/companies?scope=all", { token });
    assert.equal(allCompanies.data.companies.length, 2);
    assert.equal(allCompanies.data.unassigned[0].name, "TEST Spare Site");
    assert.equal(allCompanies.data.unassigned[0].owner, null);

    const edited = await request(base, `/api/admin/companies/${created.data.id}`, {
      method: "POST",
      token,
      body: { city: "Fort Worth", phone: "214-555-0199" },
    });
    assert.equal(edited.response.status, 200);
    assert.equal(edited.data.city, "Fort Worth");
    assert.equal(edited.data.name, "TEST Co");

    const reassigned = await request(base, `/api/admin/companies/${created.data.id}/owner`, {
      method: "POST",
      token,
      body: { ownerId: southAdmin.id },
    });
    assert.equal(reassigned.response.status, 200);
    assert.equal(reassigned.data.ownerId, southAdmin.id);
    const movedSpare = await request(base, `/api/admin/projects/${spare.id}/company`, {
      method: "POST",
      token,
      body: { companyId: created.data.id },
    });
    assert.equal(movedSpare.response.status, 200);
    assert.equal(movedSpare.data.companyId, created.data.id);
    const ownedSpare = await request(base, `/api/admin/projects/${spare.id}/owner`, {
      method: "POST",
      token,
      body: { ownerId: northAdmin.id },
    });
    assert.equal(ownedSpare.response.status, 200);

    const activity = await request(base, "/api/admin/activity?limit=20", { token });
    assert.equal(activity.response.status, 200);
    const actions = activity.data.entries.map((entry) => entry.action);
    assert.equal(actions[0], "project.set_owner");
    assert.deepEqual(actions.slice(0, 4), ["project.set_owner", "project.assign", "company.set_owner", "company.update"]);
    assert.equal(activity.data.entries[0].actor, "Test Admin (test.admin)");
    assert.match(activity.data.entries[0].centralTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} CT$/);
    assert.equal(JSON.stringify(activity.data).includes("correct-horse"), false);

    const page = await request(base, "/admin");
    assert.equal(page.response.status, 200);
    assert.match(page.text, /Out now/);
    assert.match(page.text, /id="tab-mailbox"[\s\S]{0,800}id="tab-companies"[\s\S]{0,800}id="tab-roster"[\s\S]{0,800}id="tab-invoice"/);
    const invoiceTab = page.text.indexOf('id="panel-invoice"');
    const invoiceBox = page.text.indexOf('id="invoice-panel"', invoiceTab);
    const companiesPanel = page.text.indexOf('id="panel-companies"', invoiceTab);
    assert.ok(invoiceTab >= 0 && invoiceTab < invoiceBox && invoiceBox < companiesPanel);
    assert.match(page.text.slice(invoiceTab, page.text.indexOf(">", invoiceTab) + 1), /\bhidden\b/);
    const outPanel = page.text.indexOf('id="panel-out"');
    const mailboxPanel = page.text.indexOf('id="panel-mailbox"', outPanel);
    assert.equal(page.text.slice(outPanel, mailboxPanel).includes("invoice-panel"), false);
    assert.match(page.text, /Companies/);
    assert.match(page.text, /Roster/);
    assert.match(page.text, /Activity Log/);
    assert.match(page.text, /dashboard\.js/);
    assert.match(page.text, />Logs</);
    assert.match(page.text, /Settings/);
    assert.doesNotMatch(page.text, /Payroll|Reports/);
    const script = await request(base, "/dashboard.js");
    assert.match(script.text, /\["out", "mailbox", "invoice", "companies"/);
    assert.match(script.text, /tab === "invoice"/);
    assert.match(script.text, /60_000/);
    assert.match(script.text, /Refreshes every 60 seconds/);
    assert.match(script.text, /role !== "admin"/);
    assert.match(script.text, /location\.replace\("\/"\)/);
    const crewPage = await request(base, "/");
    assert.match(crewPage.text, /Clock in/);
    assert.doesNotMatch(crewPage.text, /dashboard\.js/);
    assert.doesNotMatch(crewPage.text, /Out now/);

    const projects = await request(base, "/api/projects", { token: crewLogin.data.token });
    assert.deepEqual(projects.data.projects, []);
    const crewEmployee = await createEmployee(db, { username: "test.crew", name: "Test Crew", pin: "246811" });
    db.prepare("UPDATE employees SET assigned_project_id = ? WHERE id = ?").run(spare.id, crewEmployee.id);
    const crew = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.crew", pin: "246811" },
    });
    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token: crew.data.token,
      body: {
        action: "in",
        projectId: spare.id,
        location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() },
      },
    });
    assert.equal(clockIn.response.status, 200);
    assert.equal(clockIn.data.punch.clockOutAt, null);
    const clockOut = await request(base, "/api/clock", {
      method: "POST",
      token: crew.data.token,
      body: {
        action: "out",
        projectId: spare.id,
        location: {
          status: "captured",
          latitude: 32.78,
          longitude: -96.8,
          accuracy: 10,
          capturedAt: new Date().toISOString(),
        },
      },
    });
    assert.equal(clockOut.response.status, 200);
    assert.equal(clockOut.data.punch.clockOutLocation.latitude, 32.78);
  } finally {
    await harness.close();
  }
});

test("an existing company gains a blank contact email", () => {
  const dir = tempDir();
  const dbPath = path.join(dir, "legacy-email.sqlite");
  const legacy = new Database(dbPath);
  legacy.exec(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('employee', 'admin')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL
    );
    CREATE TABLE companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      contact_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      owner_id TEXT NOT NULL REFERENCES employees(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacy.prepare(
    `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
     VALUES ('emp-1', 'keep.me', 'Keep Me', 'hash', 'admin', 1, '2026-01-01T00:00:00.000Z')`,
  ).run();
  legacy.prepare(
    `INSERT INTO companies (
       id, name, contact_name, phone, city, address, active, owner_id, created_at, updated_at
     ) VALUES (
       'co-old', 'Old Co', 'Pat Lee', '214-555-0100', 'Dallas', '100 Main St', 1, 'emp-1',
       '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
     )`,
  ).run();
  legacy.close();

  const db = openDatabase(dbPath);
  try {
    const columns = db.prepare("PRAGMA table_info(companies)").all().map((column) => column.name);
    assert.equal(columns.includes("email"), true);
    assert.equal(columns.filter((name) => name === "email").length, 1);
    const row = db.prepare("SELECT name, contact_name, email FROM companies WHERE id = 'co-old'").get();
    assert.equal(row.name, "Old Co");
    assert.equal(row.contact_name, "Pat Lee");
    assert.equal(row.email, "");
  } finally {
    db.close();
  }

  const again = openDatabase(dbPath);
  try {
    assert.equal(again.prepare("SELECT email FROM companies WHERE id = 'co-old'").get().email, "");
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a company contact email is saved, updated, and rejected when the format is wrong", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "test.admin",
      name: "Test Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const login = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.admin", pin: "correct-horse" },
    });
    const token = login.data.token;

    const created = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: {
        name: "TEST Co",
        contactName: "Pat Lee",
        phone: "214-555-0100",
        email: "  Pat.Lee@Example.com  ",
        city: "Dallas",
        address: "100 Main St",
        ownerId: admin.id,
      },
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.email, "Pat.Lee@Example.com");
    const stored = db.prepare("SELECT email FROM companies WHERE id = ?").get(created.data.id);
    assert.equal(stored.email, "Pat.Lee@Example.com");
    const createdAudit = db.prepare("SELECT after_json FROM admin_audit WHERE action = 'company.create'").get();
    assert.equal(JSON.parse(createdAudit.after_json).email, "Pat.Lee@Example.com");

    const listed = await request(base, "/api/admin/companies?scope=all", { token });
    const company = listed.data.companies.find((row) => row.id === created.data.id);
    assert.equal(company.email, "Pat.Lee@Example.com");

    const blank = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "TEST Co Blank", ownerId: admin.id, email: "   " },
    });
    assert.equal(blank.response.status, 201);
    assert.equal(blank.data.email, "");
    assert.equal(db.prepare("SELECT email FROM companies WHERE id = ?").get(blank.data.id).email, "");

    const updated = await request(base, `/api/admin/companies/${created.data.id}`, {
      method: "POST",
      token,
      body: { email: "office@example.com" },
    });
    assert.equal(updated.response.status, 200);
    assert.equal(updated.data.email, "office@example.com");
    assert.equal(updated.data.contactName, "Pat Lee");
    const updateAudit = db
      .prepare("SELECT before_json, after_json FROM admin_audit WHERE action = 'company.update' ORDER BY id DESC LIMIT 1")
      .get();
    assert.equal(JSON.parse(updateAudit.before_json).email, "Pat.Lee@Example.com");
    assert.equal(JSON.parse(updateAudit.after_json).email, "office@example.com");

    const cleared = await request(base, `/api/admin/companies/${created.data.id}`, {
      method: "POST",
      token,
      body: { email: "" },
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.data.email, "");

    const badUpdate = await request(base, `/api/admin/companies/${created.data.id}`, {
      method: "POST",
      token,
      body: { email: "not-an-email" },
    });
    assert.equal(badUpdate.response.status, 400);
    assert.match(badUpdate.data.error, /valid email/i);
    assert.equal(db.prepare("SELECT email FROM companies WHERE id = ?").get(created.data.id).email, "");

    const beforeBadCreate = db.prepare("SELECT COUNT(*) AS n FROM companies").get().n;
    const badCreate = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "TEST Co Bad", ownerId: admin.id, email: "pat@" },
    });
    assert.equal(badCreate.response.status, 400);
    assert.match(badCreate.data.error, /valid email/i);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies").get().n, beforeBadCreate);
    assert.equal(db.prepare("SELECT id FROM companies WHERE name = 'TEST Co Bad'").get(), undefined);
  } finally {
    await harness.close();
  }
});
