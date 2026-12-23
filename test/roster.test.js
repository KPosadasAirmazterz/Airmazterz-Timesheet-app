process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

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
import { decryptString } from "../server/field-crypto.js";
import { addDays, chicagoDate, rosterWeek } from "../server/time.js";

const PIN = "918273";
const RATE = 17.65;

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-roster-"));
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

function hasKey(value, key) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (Object.hasOwn(value, key)) return true;
  return Object.values(value).some((item) => hasKey(item, key));
}

function insertPunch(db, { employeeId, projectId, clockIn, hours, open = false }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured')`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    clockIn,
    open ? null : clockIn,
    open ? null : hours,
  );
}

function insertTimesheet(db, { employeeId, projectId, weekEnding, total }) {
  db.prepare(
    `INSERT INTO timesheets (
       id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
       date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
     ) VALUES (?, ?, ?, ?, 'Alex', 'crew timesheet note', 'Alex', ?, ?, ?, 0, ?, '[]', ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    weekEnding,
    weekEnding,
    weekEnding,
    total,
    total,
    new Date().toISOString(),
  );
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

test("company_id and append-only worker notes leave existing rows alone", () => {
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
    const row = db.prepare("SELECT display_name, role, active, company_id, password_hash FROM employees WHERE id = 'emp-1'").get();
    assert.equal(row.display_name, "Keep Me");
    assert.equal(row.role, "employee");
    assert.equal(row.active, 1);
    assert.equal(row.company_id, null);
    assert.equal(row.password_hash, "hash");
    const columns = db.prepare("PRAGMA table_info(employees)").all().map((column) => column.name);
    assert.equal(columns.filter((name) => name === "company_id").length, 1);
    assert.equal(columns.includes("project_id"), false);
    assert.equal(columns.includes("note"), true);
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = 'emp-1'").get().note, "");
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = 'punch-1'").get().hours, 8);
    assert.equal(db.prepare("SELECT notes FROM timesheets WHERE id = 'sheet-1'").get().notes, "keep this note");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pay_rates WHERE employee_id = 'emp-1'").get().n, 0);
    db.prepare(
      `INSERT INTO worker_notes (employee_id, author, body, created_at, central_time)
       VALUES ('emp-1', 'cli', 'keep', '2026-01-01T00:00:00.000Z', '2025-12-31 18:00:00 CT')`,
    ).run();
    assert.throws(() => db.prepare("UPDATE worker_notes SET body = 'changed'").run(), /append-only/);
    assert.throws(() => db.prepare("DELETE FROM worker_notes").run(), /append-only/);
    assert.equal(db.prepare("SELECT body FROM worker_notes").get().body, "keep");
  } finally {
    db.close();
  }

  const again = openDatabase(dbPath);
  try {
    const columns = again.prepare("PRAGMA table_info(employees)").all().filter((column) => column.name === "company_id");
    assert.equal(columns.length, 1);
    assert.equal(again.prepare("SELECT company_id FROM employees WHERE id = 'emp-1'").get().company_id, null);
    assert.equal(again.prepare("SELECT notes FROM timesheets WHERE id = 'sheet-1'").get().notes, "keep this note");
    assert.equal(again.prepare("SELECT body FROM worker_notes").get().body, "keep");
    const triggers = again
      .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'worker_notes'")
      .get();
    assert.equal(triggers.n, 2);
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("roster is the admin path for workers, profiles, job history, and append-only notes", async () => {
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
      { name: "ZZ Fake Co", contactName: "Pat Lee", ownerId: admin.id, active: true },
      "test",
    );
    const closed = createCompany(db, { name: "ZZ Closed Co", ownerId: admin.id, active: false }, "test");
    const alpha = createProject(db, { name: "TEST Alpha", ownerId: admin.id, companyId: company.id });
    const bravo = createProject(db, { name: "TEST Bravo", ownerId: admin.id, companyId: company.id });
    const charlie = createProject(db, { name: "TEST Charlie", ownerId: admin.id, companyId: company.id });
    const delta = createProject(db, { name: "TEST Delta", ownerId: admin.id, companyId: company.id });

    const beforeEmployees = db.prepare("SELECT COUNT(*) AS n FROM employees").get().n;
    const beforeRates = db.prepare("SELECT COUNT(*) AS n FROM pay_rates").get().n;
    const body = {
      name: "ZZ Test Worker",
      username: "zz.test.worker",
      pin: PIN,
      companyId: company.id,
      hourlyRate: RATE,
      active: true,
    };

    const anon = await request(base, "/api/admin/employees", { method: "POST", body });
    assert.equal(anon.response.status, 401);
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const crewToken = crewLogin.data.token;
    const denied = await request(base, "/api/admin/employees", {
      method: "POST",
      token: crewToken,
      body: { ...body, username: "should.not.create" },
    });
    assert.equal(denied.response.status, 403);
    assert.equal(db.prepare("SELECT id FROM employees WHERE username = 'should.not.create'").get(), undefined);
    for (const urlPath of ["/api/admin/roster", `/api/admin/employees/${admin.id}`]) {
      const blocked = await request(base, urlPath, { token: crewToken });
      assert.equal(blocked.response.status, 403, urlPath);
      assert.equal(blocked.text.includes(String(RATE)), false);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees").get().n, beforeEmployees);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pay_rates").get().n, beforeRates);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "fake.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;

    const badRate = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.rate", hourlyRate: 1.234 },
    });
    assert.equal(badRate.response.status, 400);
    assert.match(badRate.data.error, /Pay rate/);
    const over = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.over", hourlyRate: 500.01 },
    });
    assert.equal(over.response.status, 400);
    const notesField = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.notes", notes: "leave notes alone" },
    });
    assert.equal(notesField.response.status, 400);
    assert.match(notesField.data.error, /Unknown field/);
    const missingCompany = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, username: "bad.company", companyId: crypto.randomUUID() },
    });
    assert.equal(missingCompany.response.status, 400);
    assert.match(missingCompany.data.error, /Company not found/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees").get().n, beforeEmployees);

    const created = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { ...body, hourlyRate: "17.65" },
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.name, "ZZ Test Worker");
    assert.equal(created.data.username, "zz.test.worker");
    assert.equal(created.data.companyId, company.id);
    assert.equal(created.data.companyName, "ZZ Fake Co");
    assert.equal(created.data.hourlyRate, RATE);
    assert.equal(created.data.active, true);
    assert.equal(created.data.jobCount, 0);
    assert.deepEqual(created.data.jobs, []);
    assert.equal(created.data.weekHours, 0);
    assert.equal(created.data.total, 0);
    assert.equal(created.data.days.length, 7);
    assert.deepEqual(created.data.hoursWeeks, []);
    assert.deepEqual(created.data.notes, []);
    assert.equal(created.data.pin, undefined);
    assert.equal(created.text.includes(PIN), false);
    assert.equal(created.text.includes("$2"), false);
    const storedRate = db
      .prepare("SELECT hourly_rate, effective_date FROM pay_rates WHERE employee_id = ? ORDER BY created_at")
      .get(created.data.id);
    assert.equal(storedRate.hourly_rate, RATE);
    assert.equal(storedRate.effective_date, chicagoDate(new Date()));

    const retired = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: {
        name: "ZZ Retired",
        username: "zz.retired",
        pin: "135790",
        companyId: closed.id,
        hourlyRate: 1,
        active: false,
      },
    });
    assert.equal(retired.response.status, 201);
    assert.equal(retired.data.active, false);
    assert.equal(retired.data.companyName, "ZZ Closed Co");

    const duplicate = await request(base, "/api/admin/employees", { method: "POST", token, body });
    assert.equal(duplicate.response.status, 400);
    assert.match(duplicate.data.error, /already exists/);

    const today = chicagoDate(new Date());
    db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), created.data.id, 9.5, addDays(today, -7), "2026-01-01T00:00:00.000Z");
    db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(crypto.randomUUID(), created.data.id, 50, addDays(today, 7), "2026-01-02T00:00:00.000Z");

    insertPunch(db, { employeeId: created.data.id, projectId: alpha.id, clockIn: "2026-12-01T15:00:00.000Z", hours: 8 });
    insertPunch(db, { employeeId: created.data.id, projectId: alpha.id, clockIn: "2026-12-02T15:00:00.000Z", hours: 4 });
    insertPunch(db, { employeeId: created.data.id, projectId: bravo.id, clockIn: "2026-12-02T16:00:00.000Z", hours: 2 });
    insertPunch(db, { employeeId: created.data.id, projectId: alpha.id, clockIn: "2026-12-08T15:00:00.000Z", hours: 8 });
    insertPunch(db, { employeeId: created.data.id, projectId: delta.id, clockIn: "2026-12-01T18:00:00.000Z", hours: 0 });
    insertPunch(db, {
      employeeId: created.data.id,
      projectId: delta.id,
      clockIn: "2026-12-09T15:00:00.000Z",
      open: true,
    });
    insertTimesheet(db, { employeeId: created.data.id, projectId: alpha.id, weekEnding: "2026-12-06", total: 8 });
    insertTimesheet(db, { employeeId: created.data.id, projectId: charlie.id, weekEnding: "2026-12-06", total: 5 });
    insertTimesheet(db, { employeeId: created.data.id, projectId: charlie.id, weekEnding: "2026-12-13", total: 0 });

    const rosterBounds = rosterWeek();
    const roster = await request(base, "/api/admin/roster", { token });
    assert.equal(roster.response.status, 200);
    assert.equal(roster.data.weekStart, rosterBounds.start);
    assert.equal(roster.data.weekEnd, rosterBounds.end);
    assert.equal(roster.data.workers.some((worker) => worker.username === "fake.admin"), false);
    const listed = roster.data.workers.find((worker) => worker.name === "ZZ Test Worker");
    assert.ok(listed);
    assert.equal(listed.companyName, "ZZ Fake Co");
    assert.equal(listed.hourlyRate, RATE);
    assert.equal(listed.active, true);
    assert.equal(listed.jobCount, 4);
    const currentWeekHours = [
      ["2026-12-01", 8],
      ["2026-12-02", 6],
      ["2026-12-08", 8],
    ]
      .filter(([date]) => date >= rosterBounds.start && date <= rosterBounds.end)
      .reduce((sum, [, hours]) => sum + hours, 0);
    assert.equal(listed.weekHours, currentWeekHours);
    const inactive = roster.data.workers.find((worker) => worker.name === "ZZ Retired");
    assert.equal(inactive.active, false);
    assert.equal(inactive.companyName, "ZZ Closed Co");
    const unassigned = roster.data.workers.find((worker) => worker.username === "crew.one");
    assert.equal(unassigned.hourlyRate, null);
    assert.equal(unassigned.companyName, null);
    assert.equal(unassigned.jobCount, 0);

    const profile = await request(base, `/api/admin/employees/${created.data.id}`, { token });
    assert.equal(profile.response.status, 200);
    assert.equal(profile.data.jobCount, 4);
    assert.equal(profile.data.weekStart, rosterBounds.start);
    assert.equal(profile.data.weekEnd, rosterBounds.end);
    assert.equal(profile.data.weekHours, currentWeekHours);
    assert.deepEqual(
      profile.data.jobs.map((job) => [job.projectName, job.companyName, job.weekEnding, job.hours]),
      [
        ["TEST Alpha", "ZZ Fake Co", "2026-12-13", 8],
        ["TEST Alpha", "ZZ Fake Co", "2026-12-06", 12],
        ["TEST Bravo", "ZZ Fake Co", "2026-12-06", 2],
        ["TEST Charlie", "ZZ Fake Co", "2026-12-06", 5],
      ],
    );
    assert.equal(profile.data.days.length, 7);
    assert.deepEqual(
      profile.data.hoursWeeks
        .filter((entry) => entry.weekEnd !== rosterBounds.end)
        .map((entry) => [
          entry.weekStart,
          entry.weekEnd,
          entry.total,
          entry.days.filter((day) => day.hours > 0).map((day) => [day.date, day.hours]),
        ]),
      [
        ["2026-12-07", "2026-12-13", 8, [["2026-12-08", 8]]],
        ["2026-11-30", "2026-12-06", 14, [["2026-12-01", 8], ["2026-12-02", 6]]],
      ].filter((entry) => entry[1] !== rosterBounds.end),
    );
    assert.equal(profile.data.hoursWeeks.every((entry) => entry.days.length === 7), true);
    assert.equal(JSON.stringify(profile.data).includes("crew timesheet note"), false);
    assert.equal(JSON.stringify(profile.data.hoursWeeks).includes("TEST Charlie"), false);

    const first = await request(base, `/api/admin/employees/${created.data.id}/notes`, {
      method: "POST",
      token,
      body: { body: "  First note (FAKE).  " },
    });
    assert.equal(first.response.status, 201);
    assert.equal(first.data.body, "First note (FAKE).");
    assert.equal(first.data.author, "Fake Admin (fake.admin)");
    assert.match(first.data.centralTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} CT$/);
    const second = await request(base, `/api/admin/employees/${created.data.id}/notes`, {
      method: "POST",
      token,
      body: { body: "Second note (FAKE)." },
    });
    assert.equal(second.response.status, 201);
    const again = await request(base, `/api/admin/employees/${created.data.id}`, { token });
    assert.deepEqual(
      again.data.notes.map((note) => note.body),
      ["Second note (FAKE).", "First note (FAKE)."],
    );
    assert.equal(again.data.notes[0].author, "Fake Admin (fake.admin)");
    assert.match(again.data.notes[0].centralTime, / CT$/);

    const emptyNote = await request(base, `/api/admin/employees/${created.data.id}/notes`, {
      method: "POST",
      token,
      body: { body: "   " },
    });
    assert.equal(emptyNote.response.status, 400);
    const editAttempt = await request(base, `/api/admin/employees/${created.data.id}/notes`, {
      method: "POST",
      token,
      body: { body: "nope", id: first.data.id },
    });
    assert.equal(editAttempt.response.status, 400);
    const removed = await request(base, `/api/admin/employees/${created.data.id}/notes`, {
      method: "DELETE",
      token,
    });
    assert.equal(removed.response.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worker_notes WHERE employee_id = ?").get(created.data.id).n, 2);
    assert.throws(
      () => db.prepare("UPDATE worker_notes SET body = 'tampered' WHERE id = ?").run(first.data.id),
      /append-only/,
    );
    assert.equal(db.prepare("SELECT body FROM worker_notes WHERE id = ?").get(first.data.id).body, "First note (FAKE).");
    assert.equal(db.prepare("SELECT notes FROM timesheets WHERE employee_id = ? LIMIT 1").get(created.data.id).notes, "crew timesheet note");

    const noteOnAdmin = await request(base, `/api/admin/employees/${admin.id}/notes`, {
      method: "POST",
      token,
      body: { body: "not a worker" },
    });
    assert.equal(noteOnAdmin.response.status, 404);

    const createAudit = db
      .prepare("SELECT actor, after_json FROM admin_audit WHERE action = 'employee.create' AND target_id = ?")
      .get(created.data.id);
    assert.equal(createAudit.actor, "Fake Admin (fake.admin)");
    const after = JSON.parse(createAudit.after_json);
    assert.equal(after.hourlyRate, RATE);
    assert.equal(after.companyId, company.id);
    assert.equal(after.active, true);
    assert.equal(after.pin, undefined);
    const noteAudit = db
      .prepare("SELECT after_json FROM admin_audit WHERE action = 'employee.note' AND target_id = ? ORDER BY id DESC")
      .get(created.data.id);
    assert.equal(JSON.parse(noteAudit.after_json).note, "Second note (FAKE).");
    assert.equal(JSON.stringify(db.prepare("SELECT after_json FROM admin_audit").all()).includes(PIN), false);

    const openPunch = insertPunch(db, {
      employeeId: created.data.id,
      projectId: alpha.id,
      clockIn: "2026-12-11T15:00:00.000Z",
      open: true,
    });
    assert.equal(openPunch, undefined);
    const out = await request(base, "/api/admin/out?scope=all", { token });
    const clocked = out.data.groups.flatMap((group) => group.sites.flatMap((site) => site.workers));
    const visible = clocked.find((worker) => worker.name === "ZZ Test Worker");
    assert.equal(visible.employeeId, created.data.id);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.test.worker", pin: PIN },
    });
    assert.equal(workerLogin.response.status, 200);
    assert.equal(hasKey(workerLogin.data, "hourlyRate"), false);
    assert.equal(hasKey(workerLogin.data, "notes"), false);
    assert.equal(workerLogin.text.includes("First note"), false);
    assert.equal(workerLogin.text.includes(String(RATE)), false);
    const me = await request(base, "/api/me", { token: workerLogin.data.token });
    assert.deepEqual(Object.keys(me.data).sort(), ["id", "name", "role", "username"]);
    assert.equal(me.text.includes("First note"), false);
    const week = await request(base, `/api/week?projectId=${alpha.id}`, { token: workerLogin.data.token });
    assert.equal(week.response.status, 200);
    assert.equal(hasKey(week.data, "hourlyRate"), false);
    assert.equal(week.text.includes("First note"), false);
    assert.equal(week.text.includes("17.65"), false);

    const companies = await request(base, "/api/admin/companies?scope=all", { token });
    assert.equal(hasKey(companies.data, "hourlyRate"), false);
    assert.equal(hasKey(companies.data, "jobs"), false);
    assert.equal(companies.text.includes("ZZ Test Worker"), false);

    const page = await request(base, "/admin");
    assert.match(page.text, /id="tab-roster"/);
    assert.match(page.text, />Activity Log</);
    assert.doesNotMatch(page.text, />Activity</);
    const script = fs.readFileSync(path.join("public", "dashboard.js"), "utf8");
    assert.equal(script.match(/function renderProfile/g).length, 1);
    assert.match(script, /worker\.employeeId/);
    assert.match(script, /activityWorkerId/);
    const companiesFn = script.slice(script.indexOf("function renderCompanies"), script.indexOf("function statusLabel"));
    assert.doesNotMatch(companiesFn, /\/api\/admin\/employees|Add employee|Add worker|hourlyRate/);
    const weekReview = fs.readFileSync(path.join("public", "admin.js"), "utf8");
    assert.match(weekReview, /\/admin#worker=/);
    assert.equal(fs.readFileSync(path.join("server", "companies.js"), "utf8").includes("worker_notes"), false);
  } finally {
    await harness.close();
  }
});

test("an admin can add an employee with only a name", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "name.admin", name: "Name Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "name.admin", pin: "correct-horse" },
    });
    const created = await request(harness.base, "/api/admin/employees", {
      method: "POST",
      token: login.data.token,
      body: { name: "Only Name" },
    });
    assert.equal(created.response.status, 201, created.data?.error || created.text);
    assert.equal(created.data.name, "Only Name");
    assert.match(created.data.username, /^[a-z0-9][a-z0-9._-]+[a-z0-9]$/);
    assert.equal(created.data.companyId, null);
    assert.equal(created.data.hourlyRate, null);
    assert.equal(created.data.active, true);
    assert.equal(created.data.w9, null);
    const row = harness.db.prepare("SELECT pin_ciphertext, tin_ciphertext FROM employees WHERE id = ?").get(created.data.id);
    assert.ok(row.pin_ciphertext);
    assert.equal(row.tin_ciphertext, null);
    const revealed = await request(harness.base, `/api/admin/employees/${created.data.id}/pin/reveal`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    assert.equal(revealed.response.status, 200);
    assert.match(revealed.data.pin, /^\d{6,8}$/);
    const loginWorker = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: created.data.username, pin: revealed.data.pin },
    });
    assert.equal(loginWorker.response.status, 200, loginWorker.data?.error || loginWorker.text);
  } finally {
    await harness.close();
  }
});

test("an admin can add an employee with optional fields and an encrypted TIN", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "full.admin", name: "Full Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "full.crew", name: "Full Crew", pin: "246810" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "full.admin", pin: "correct-horse" },
    });
    const crew = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "full.crew", pin: "246810" },
    });
    const tin = "912-70-1234";
    const created = await request(harness.base, "/api/admin/employees", {
      method: "POST",
      token: login.data.token,
      body: {
        name: "Casey Contractor",
        username: "casey.contractor",
        pin: "246813",
        phone: "214-555-0148",
        email: "casey.fake@example.com",
        address1: "9 Fake Street",
        city: "Dallas",
        state: "TX",
        zip: "75201",
        trade: "Welding",
        tin,
        businessName: "Casey LLC",
        taxClass: "llc",
        emergencyName: "Pat Example",
        emergencyRelationship: "Sibling",
        emergencyPhone: "214-555-0198",
      },
    });
    assert.equal(created.response.status, 201, created.data?.error || created.text);
    assert.equal(created.data.phone, "214-555-0148");
    assert.equal(created.data.trade, "Welding");
    assert.equal(created.data.w9.businessName, "Casey LLC");
    assert.equal(created.data.w9.tinOnFile, true);
    assert.equal(created.data.w9.tin, undefined);
    assert.equal(JSON.stringify(created.data).includes("912701234"), false);
    assert.equal(JSON.stringify(created.data).includes(tin), false);
    const row = harness.db.prepare("SELECT tin_ciphertext, ssn_last4_ciphertext FROM employees WHERE id = ?").get(created.data.id);
    assert.equal(row.tin_ciphertext.includes("912701234"), false);
    assert.equal(decryptString(row.tin_ciphertext), "912701234");
    assert.equal(decryptString(row.ssn_last4_ciphertext), "1234");
    const crewReveal = await request(harness.base, `/api/admin/employees/${created.data.id}/w9-tin/reveal`, {
      method: "POST",
      token: crew.data.token,
      body: {},
    });
    assert.equal(crewReveal.response.status, 403);
    const revealed = await request(harness.base, `/api/admin/employees/${created.data.id}/w9-tin/reveal`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.tin, "912-70-1234");
    const audit = harness.db
      .prepare("SELECT after_json FROM admin_audit WHERE action = 'w9.reveal' AND target_id = ?")
      .get(created.data.id);
    assert.equal(audit.after_json.includes("912701234"), false);
    assert.equal(audit.after_json.includes("912-70-1234"), false);
  } finally {
    await harness.close();
  }
});

test("roster hours use the Monday–Sunday week and keep a log of past dates", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "hours.admin",
      name: "Hours Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "hours.crew", name: "Hours Crew", pin: "246810" });
    const company = createCompany(db, { name: "ZZ Hours Co", ownerId: admin.id, active: true }, "test");
    const site = createProject(db, { name: "TEST Hours Site", ownerId: admin.id, companyId: company.id });

    const week = rosterWeek();
    const previousMonday = addDays(week.start, -7);
    const previousSunday = addDays(week.start, -1);
    const openDay = addDays(week.start, 1) <= week.end ? addDays(week.start, 1) : week.start;
    insertPunch(db, {
      employeeId: worker.id,
      projectId: site.id,
      clockIn: `${previousMonday}T18:00:00.000Z`,
      hours: 5,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: site.id,
      clockIn: `${previousSunday}T18:00:00.000Z`,
      hours: 4,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: site.id,
      clockIn: `${week.start}T18:00:00.000Z`,
      hours: 7,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: site.id,
      clockIn: `${openDay}T19:00:00.000Z`,
      open: true,
    });

    const login = await request(base, "/api/login", {
      method: "POST",
      body: { username: "hours.admin", pin: "correct-horse" },
    });
    const token = login.data.token;
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "hours.crew", pin: "246810" },
    });
    const denied = await request(base, `/api/admin/employees/${worker.id}`, { token: crewLogin.data.token });
    assert.equal(denied.response.status, 403);

    const roster = await request(base, "/api/admin/roster", { token });
    assert.equal(roster.response.status, 200);
    assert.equal(roster.data.weekStart, week.start);
    assert.equal(roster.data.weekEnd, week.end);
    const listed = roster.data.workers.find((row) => row.id === worker.id);
    assert.equal(listed.weekHours, 7);

    const profile = await request(base, `/api/admin/employees/${worker.id}`, { token });
    assert.equal(profile.response.status, 200);
    assert.equal(profile.data.weekHours, 7);
    assert.equal(profile.data.total, 7);
    assert.equal(profile.data.regular, 7);
    assert.equal(profile.data.overtime, 0);
    assert.deepEqual(
      profile.data.days.map((day) => [day.day, day.date, day.hours]),
      [
        ["Mon", week.start, 7],
        ["Tue", addDays(week.start, 1), 0],
        ["Wed", addDays(week.start, 2), 0],
        ["Thu", addDays(week.start, 3), 0],
        ["Fri", addDays(week.start, 4), 0],
        ["Sat", addDays(week.start, 5), 0],
        ["Sun", week.end, 0],
      ],
    );
    assert.deepEqual(
      profile.data.hoursWeeks.map((entry) => [
        entry.weekStart,
        entry.weekEnd,
        entry.total,
        entry.days.filter((day) => day.hours > 0).map((day) => [day.date, day.hours]),
      ]),
      [[previousMonday, previousSunday, 9, [[previousMonday, 5], [previousSunday, 4]]]],
    );
  } finally {
    await harness.close();
  }
});
