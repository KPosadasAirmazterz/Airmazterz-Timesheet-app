import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { addDays, chicagoDate } from "../server/time.js";

const PIN = "918273";
const RATE = 17.65;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-emp-"));
}

async function start() {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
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

function employeeCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM employees").get().n;
}

function payCount(db) {
  return db.prepare("SELECT COUNT(*) AS n FROM pay_rates").get().n;
}

function hasKey(value, key) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (Object.hasOwn(value, key)) return true;
  return Object.values(value).some((item) => hasKey(item, key));
}

const LEGACY_SCHEMA = `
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
    in_status TEXT NOT NULL CHECK (in_status IN ('captured', 'no_location'))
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
    submitted_at TEXT NOT NULL
  );
`;

test("adding project_id keeps existing employees, punches, and notes", () => {
  const dir = tempDir();
  const dbPath = path.join(dir, "legacy.sqlite");
  const legacy = new Database(dbPath);
  legacy.exec(LEGACY_SCHEMA);
  legacy
    .prepare(
      `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
       VALUES ('emp-1', 'keep.me', 'Keep Me', 'hash', 'employee', 1, '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO projects (id, name, active, created_at)
       VALUES ('proj-1', 'Legacy Yard', 1, '2026-01-01T00:00:00.000Z')`,
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO punches (id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status)
       VALUES ('punch-1', 'emp-1', 'proj-1', '2026-12-01T15:00:00.000Z', '2026-12-01T23:00:00.000Z', 8, 'captured')`,
    )
    .run();
  legacy
    .prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
       ) VALUES (
         'sheet-1', 'emp-1', 'proj-1', '2026-12-06', 'Alex', 'keep this note', 'Alex', '2026-12-06',
         '2026-12-06', 8, 0, 8, '[]', '2026-12-06T00:00:00.000Z'
       )`,
    )
    .run();
  legacy.close();

  const db = openDatabase(dbPath);
  try {
    const row = db.prepare("SELECT display_name, role, active, project_id, password_hash FROM employees WHERE id = 'emp-1'").get();
    assert.equal(row.display_name, "Keep Me");
    assert.equal(row.role, "employee");
    assert.equal(row.active, 1);
    assert.equal(row.project_id, null);
    assert.equal(row.password_hash, "hash");
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = 'punch-1'").get().hours, 8);
    assert.equal(db.prepare("SELECT notes FROM timesheets WHERE id = 'sheet-1'").get().notes, "keep this note");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pay_rates WHERE employee_id = 'emp-1'").get().n, 0);
    const projectColumns = db.prepare("PRAGMA table_info(employees)").all().filter((column) => column.name === "project_id");
    assert.equal(projectColumns.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees").get().n, 1);
  } finally {
    db.close();
  }

  const again = openDatabase(dbPath);
  try {
    const columns = again.prepare("PRAGMA table_info(employees)").all().filter((column) => column.name === "project_id");
    assert.equal(columns.length, 1);
    assert.equal(again.prepare("SELECT project_id FROM employees WHERE id = 'emp-1'").get().project_id, null);
    assert.equal(again.prepare("SELECT notes FROM timesheets WHERE id = 'sheet-1'").get().notes, "keep this note");
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("admin can add an employee with a job site and pay rate, and crew cannot", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "fake.admin",
      name: "Fake Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const company = createCompany(
      db,
      { name: "FAKE COMPANY", contactName: "Pat Lee", ownerId: admin.id, active: true },
      "test",
    );
    const project = createProject(db, {
      name: "TEST SITE - FAKE",
      ownerId: admin.id,
      companyId: company.id,
      actor: "test",
    });
    const retired = createProject(db, { name: "TEST Closed Site", ownerId: admin.id, actor: "test" });
    db.prepare("UPDATE projects SET active = 0 WHERE id = ?").run(retired.id);

    const beforeEmployees = employeeCount(db);
    const beforeRates = payCount(db);
    const body = {
      name: "Test Worker (FAKE)",
      username: "test.worker.fake",
      pin: PIN,
      projectId: project.id,
      hourlyRate: RATE,
    };

    const anon = await request(base, "/api/admin/employees", { method: "POST", body });
    assert.equal(anon.response.status, 401);
    assert.equal(anon.data.error, "Login required.");
    assert.equal(JSON.stringify(anon.data).includes(String(RATE)), false);

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(crewLogin.response.status, 200);
    const crewToken = crewLogin.data.token;
    const denied = await request(base, "/api/admin/employees", {
      method: "POST",
      token: crewToken,
      body: { ...body, username: "should.not.create" },
    });
    assert.equal(denied.response.status, 403);
    assert.equal(denied.data.error, "Administrator login required.");
    assert.equal(JSON.stringify(denied.data).includes("hourlyRate"), false);
    assert.equal(employeeCount(db), beforeEmployees);
    assert.equal(payCount(db), beforeRates);
    assert.equal(db.prepare("SELECT id FROM employees WHERE username = 'should.not.create'").get(), undefined);

    const companiesDenied = await request(base, "/api/admin/companies?scope=all", { token: crewToken });
    assert.equal(companiesDenied.response.status, 403);
    assert.equal(hasKey(companiesDenied.data, "hourlyRate"), false);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "fake.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;

    const missing = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "Nope" },
    });
    assert.equal(missing.response.status, 400);
    const badRate = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.rate", hourlyRate: 0 },
    });
    assert.equal(badRate.response.status, 400);
    assert.match(badRate.data.error, /Pay rate/);
    const cents = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.cents", hourlyRate: 1.234 },
    });
    assert.equal(cents.response.status, 400);
    const over = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.over", hourlyRate: 500.01 },
    });
    assert.equal(over.response.status, 400);
    const notes = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.notes", notes: "leave notes alone" },
    });
    assert.equal(notes.response.status, 400);
    assert.match(notes.data.error, /Unknown field/);
    const closed = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.site", projectId: retired.id },
    });
    assert.equal(closed.response.status, 400);
    assert.match(closed.data.error, /active project/);
    const missingSite = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.missing", projectId: crypto.randomUUID() },
    });
    assert.equal(missingSite.response.status, 400);
    assert.equal(employeeCount(db), beforeEmployees);
    assert.equal(payCount(db), beforeRates);

    const stringRate = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, hourlyRate: "17.65" },
    });
    assert.equal(stringRate.response.status, 201);
    assert.equal(stringRate.data.name, "Test Worker (FAKE)");
    assert.equal(stringRate.data.username, "test.worker.fake");
    assert.equal(stringRate.data.role, "employee");
    assert.equal(stringRate.data.pin, undefined);
    assert.equal(stringRate.data.hourlyRate, RATE);
    assert.equal(stringRate.data.projectId, project.id);
    assert.equal(stringRate.data.projectName, "TEST SITE - FAKE");
    assert.equal(stringRate.data.companyId, company.id);
    assert.equal(stringRate.data.companyName, "FAKE COMPANY");
    assert.equal(stringRate.data.effectiveDate, chicagoDate(new Date()));
    assert.equal(JSON.stringify(stringRate.data).includes(PIN), false);
    assert.equal(JSON.stringify(stringRate.data).includes("$2"), false);

    const stored = db.prepare("SELECT project_id, role, display_name FROM employees WHERE id = ?").get(stringRate.data.id);
    assert.equal(stored.project_id, project.id);
    assert.equal(stored.role, "employee");
    assert.equal(stored.display_name, "Test Worker (FAKE)");
    assert.equal(db.prepare("SELECT hourly_rate, effective_date FROM pay_rates WHERE employee_id = ?").get(stringRate.data.id).hourly_rate, RATE);

    const duplicate = await request(base, "/api/admin/employees", { method: "POST", token, body });
    assert.equal(duplicate.response.status, 400);
    assert.match(duplicate.data.error, /already exists/);
    assert.equal(payCount(db), beforeRates + 1);

    const today = chicagoDate(new Date());
    db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), stringRate.data.id, 9.5, addDays(today, -1), "2026-01-01T00:00:00.000Z");
    db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), stringRate.data.id, 50, addDays(today, 1), "2026-01-02T00:00:00.000Z");

    const page = await request(base, "/api/admin/companies?scope=mine", { token });
    assert.equal(page.response.status, 200);
    const listed = page.data.employees.find((worker) => worker.name === "Test Worker (FAKE)");
    assert.ok(listed);
    assert.equal(listed.hourlyRate, RATE);
    assert.equal(listed.projectName, "TEST SITE - FAKE");
    assert.equal(listed.companyName, "FAKE COMPANY");
    assert.equal(page.data.employees.some((worker) => worker.username === "crew.one"), false);
    const card = page.data.companies.find((item) => item.name === "FAKE COMPANY");
    assert.equal(card.employeeCount, 1);
    assert.equal(card.contactName, "Pat Lee");
    assert.equal(card.sites[0].workers[0].name, "Test Worker (FAKE)");
    assert.equal(card.sites[0].workers[0].hourlyRate, RATE);

    const everyone = await request(base, "/api/admin/companies?scope=all", { token });
    const unassigned = everyone.data.employees.find((worker) => worker.username === "crew.one");
    assert.equal(unassigned.hourlyRate, null);
    assert.equal(unassigned.projectId, null);

    const audit = db
      .prepare("SELECT actor, after_json FROM admin_audit WHERE action = 'employee.create' AND target_id = ?")
      .get(stringRate.data.id);
    assert.equal(audit.actor, "Fake Admin (fake.admin)");
    assert.equal(audit.after_json.includes(PIN), false);
    const after = JSON.parse(audit.after_json);
    assert.equal(after.hourlyRate, RATE);
    assert.equal(after.jobSite, "TEST SITE - FAKE");
    assert.equal(after.companyName, "FAKE COMPANY");
    assert.equal(after.pin, undefined);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.worker.fake", pin: PIN },
    });
    assert.equal(workerLogin.response.status, 200);
    assert.deepEqual(Object.keys(workerLogin.data.employee).sort(), ["id", "name", "role", "username"]);
    assert.equal(hasKey(workerLogin.data, "hourlyRate"), false);
    assert.equal(workerLogin.text.includes(String(RATE)), false);
    const workerToken = workerLogin.data.token;

    const me = await request(base, "/api/me", { token: workerToken });
    assert.equal(me.response.status, 200);
    assert.deepEqual(Object.keys(me.data).sort(), ["id", "name", "role", "username"]);
    assert.equal(hasKey(me.data, "hourlyRate"), false);
    assert.equal(hasKey(me.data, "projectId"), false);

    const projects = await request(base, "/api/projects", { token: workerToken });
    assert.equal(projects.response.status, 200);
    for (const item of projects.data.projects) {
      assert.deepEqual(Object.keys(item).sort(), ["id", "name"]);
    }
    assert.equal(hasKey(projects.data, "hourlyRate"), false);
    assert.equal(projects.text.includes(String(RATE)), false);

    const week = await request(base, `/api/week?projectId=${project.id}`, { token: workerToken });
    assert.equal(week.response.status, 200);
    assert.equal(hasKey(week.data, "hourlyRate"), false);
    assert.equal(hasKey(week.data, "payRate"), false);
    assert.equal(hasKey(week.data, "hourly_rate"), false);
    assert.equal(week.text.includes(String(RATE)), false);
    assert.equal(week.text.includes("17.65"), false);

    const crewAgain = await request(base, "/api/admin/employees", {
      method: "POST",
      token: workerToken,
      body: { ...body, username: "still.blocked" },
    });
    assert.equal(crewAgain.response.status, 403);
    assert.equal(db.prepare("SELECT id FROM employees WHERE username = 'still.blocked'").get(), undefined);
  } finally {
    await harness.close();
  }
});
