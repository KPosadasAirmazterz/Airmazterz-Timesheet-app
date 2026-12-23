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
import { assignProject, createCompany, updateCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { summarizePunches } from "../server/hours.js";
import { invoiceWeek } from "../server/invoice.js";
import { setCompanyPortal } from "../server/portal.js";
import { chicagoDate, weekEndingForInstant, weekStartMonday } from "../server/time.js";
import {
  FALLBACK_TIME_ZONE,
  formatPunchClock,
  lookupTimeZone,
  recomputeProjectTimeZone,
  zoneLabel,
} from "../server/timezone.js";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-tz-"));
}

test("derives IANA zones from US site coordinates and falls back to Chicago", () => {
  assert.equal(lookupTimeZone(32.7767, -96.797), "America/Chicago");
  assert.equal(lookupTimeZone(40.7128, -74.006), "America/New_York");
  assert.equal(lookupTimeZone(39.7392, -104.9903), "America/Denver");
  assert.equal(lookupTimeZone(34.0522, -118.2437), "America/Los_Angeles");
  assert.equal(lookupTimeZone(33.4484, -112.074), "America/Phoenix");
  assert.equal(lookupTimeZone(Number.NaN, -96.797), FALLBACK_TIME_ZONE);
  assert.equal(lookupTimeZone(0, 0), FALLBACK_TIME_ZONE);
  assert.equal(zoneLabel("America/Chicago"), "CT");
  assert.equal(zoneLabel("America/New_York"), "ET");
  assert.equal(zoneLabel("America/Denver"), "MT");
  assert.equal(formatPunchClock("2026-12-11T13:02:00.000Z", "America/Chicago"), "7:02 AM CT");
  assert.equal(formatPunchClock("2026-12-11T11:15:00.000Z", "America/New_York"), "6:15 AM ET");
});

test("additive time_zone migration backfills existing sites and stays idempotent", () => {
  const dir = tempDir();
  const dbPath = path.join(dir, "legacy.sqlite");
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('employee', 'admin', 'superadmin')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      note TEXT NOT NULL DEFAULT '',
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
      updated_at TEXT NOT NULL,
      site_lat REAL,
      site_lng REAL
    );
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL,
      company_id TEXT,
      site_address TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE punches (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      clock_in_at TEXT NOT NULL,
      clock_out_at TEXT,
      hours REAL,
      in_status TEXT NOT NULL,
      in_lat REAL,
      in_lng REAL
    );
  `);
  raw.prepare(
    "INSERT INTO employees (id, username, display_name, password_hash, role, created_at) VALUES ('adm', 'office', 'Office', 'x', 'admin', '2026-01-01T00:00:00.000Z')",
  ).run();
  raw.prepare(
    "INSERT INTO companies (id, name, owner_id, created_at, updated_at, site_lat, site_lng) VALUES ('co-ny', 'NY Co', 'adm', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 40.7128, -74.006)",
  ).run();
  raw.prepare(
    "INSERT INTO projects (id, name, created_at, company_id, site_address) VALUES ('site-ny', 'NY Yard', '2026-01-01T00:00:00.000Z', 'co-ny', '')",
  ).run();
  raw.prepare(
    "INSERT INTO projects (id, name, created_at, company_id, site_address) VALUES ('site-unknown', 'Unknown Yard', '2026-01-01T00:00:00.000Z', NULL, '')",
  ).run();
  raw.close();

  const db = openDatabase(dbPath);
  try {
    const columns = db.prepare("PRAGMA table_info(projects)").all().map((column) => column.name);
    assert.equal(columns.includes("time_zone"), true);
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = 'site-ny'").get().time_zone, "America/New_York");
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = 'site-unknown'").get().time_zone, "America/Chicago");
  } finally {
    db.close();
  }

  const again = openDatabase(dbPath);
  try {
    assert.equal(again.prepare("SELECT time_zone FROM projects WHERE id = 'site-ny'").get().time_zone, "America/New_York");
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("clock-in stores the site zone and company coordinates recompute it", async () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, { reverseGeocode: async () => "1 Main St, Denver, CO" });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Ana HVAC", pin: "246810" });
    const site = createProject(db, { name: "Denver Yard", ownerId: admin.id });
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(site.id).time_zone, "America/Chicago");
    db.prepare("UPDATE employees SET assigned_project_id = ? WHERE id = ?").run(site.id, worker.id);
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "crew.one", pin: "246810" }),
    }).then((response) => response.json());
    const clockIn = await fetch(`${base}/api/clock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${login.token}` },
      body: JSON.stringify({
        action: "in",
        location: { status: "captured", latitude: 39.7392, longitude: -104.9903, accuracy: 8 },
      }),
    });
    assert.equal(clockIn.status, 200);
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(site.id).time_zone, "America/Denver");

    const company = createCompany(
      db,
      { name: "East Co", ownerId: admin.id, siteLat: 40.7128, siteLng: -74.006 },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(site.id).time_zone, "America/New_York");
    updateCompany(db, company.id, { siteLat: 34.0522, siteLng: -118.2437 }, "test");
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(site.id).time_zone, "America/Los_Angeles");
    recomputeProjectTimeZone(db, site.id);
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(site.id).time_zone, "America/Los_Angeles");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Central Time sites keep the same day buckets, overnight hours, and week totals", () => {
  const overnight = summarizePunches(
    [
      {
        id: "night",
        time_zone: "America/Chicago",
        clock_in_at: "2026-12-06T04:00:00.000Z",
        clock_out_at: "2026-12-06T12:00:00.000Z",
        hours: 8,
      },
    ],
    "2026-12-06",
  );
  assert.equal(chicagoDate("2026-12-06T04:00:00.000Z"), "2026-12-05");
  assert.equal(overnight.days.find((day) => day.date === "2026-12-05").hours, 8);
  assert.equal(overnight.days.find((day) => day.date === "2026-12-06").hours, 0);
  assert.equal(overnight.total, 8);

  const punches = [
    {
      id: "later",
      project_id: "project-b",
      time_zone: "America/Chicago",
      clock_in_at: "2026-11-24T15:00:00.000Z",
      clock_out_at: "2026-11-25T11:00:00.000Z",
      hours: 20,
    },
    {
      id: "earlier",
      project_id: "project-a",
      time_zone: "America/Chicago",
      clock_in_at: "2026-11-23T14:00:00.000Z",
      clock_out_at: "2026-11-24T20:00:00.000Z",
      hours: 30,
    },
  ];
  const combined = summarizePunches(punches, "2026-11-29");
  assert.equal(combined.regular, 40);
  assert.equal(combined.overtime, 10);
  assert.equal(combined.total, 50);
});

test("Eastern site punches bucket on the site local day and leave approved sheets unchanged", async () => {
  const sundayNightEt = "2026-12-07T04:30:00.000Z";
  assert.equal(chicagoDate(sundayNightEt), "2026-12-06");
  const eastern = summarizePunches(
    [
      {
        id: "east-night",
        project_id: "east",
        time_zone: "America/New_York",
        clock_in_at: sundayNightEt,
        clock_out_at: "2026-12-07T08:30:00.000Z",
        hours: 4,
      },
    ],
    "2026-12-06",
  );
  assert.equal(eastern.days.find((day) => day.date === "2026-12-06").hours, 4);
  const nextWeek = summarizePunches(
    [
      {
        id: "east-monday",
        project_id: "east",
        time_zone: "America/New_York",
        clock_in_at: "2026-12-07T05:30:00.000Z",
        clock_out_at: "2026-12-07T09:30:00.000Z",
        hours: 4,
      },
    ],
    "2026-12-06",
  );
  assert.equal(nextWeek.total, 0);

  const dir = tempDir();
  const db = openDatabase(path.join(dir, "app.sqlite"));
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, {
      username: "east.worker",
      name: "East Worker",
      pin: "246810",
      hourlyRate: 20,
      effectiveDate: "2026-12-01",
    });
    const site = createProject(db, { name: "NY Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "NY Co", ownerId: admin.id, siteLat: 40.7128, siteLng: -74.006, billRates: [{ trade: "General Labor", rate: 40 }] },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, company_id = ?, trade = ? WHERE id = ?").run(
      site.id,
      company.id,
      "General Labor",
      worker.id,
    );
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 4, 'no_location', 'no_location')`,
    ).run(crypto.randomUUID(), worker.id, site.id, "2026-12-07T05:30:00.000Z", "2026-12-07T09:30:00.000Z");
    const sheetId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at, approved_at
       ) VALUES (?, ?, ?, '2026-12-06', 'Foreman', '', '', '2026-12-06', '2026-12-06', 4, 0, 4, ?, ?, ?)`,
    ).run(
      sheetId,
      worker.id,
      site.id,
      JSON.stringify({ days: [{ day: "Sun", date: "2026-12-06", hours: 4 }], punchIds: [] }),
      "2026-12-06T12:00:00.000Z",
      "2026-12-06T13:00:00.000Z",
    );

    const invoice = invoiceWeek(db, { weekEnding: "2026-12-06" }, new Date("2026-12-09T18:00:00.000Z"));
    const line = invoice.companies.flatMap((row) => row.projects).flatMap((row) => row.workers)[0];
    assert.equal(line, undefined);
    const stored = db.prepare("SELECT total_hours, days_json, approved_at FROM timesheets WHERE id = ?").get(sheetId);
    assert.equal(stored.total_hours, 4);
    assert.equal(JSON.parse(stored.days_json).days[0].hours, 4);
    assert.equal(stored.approved_at, "2026-12-06T13:00:00.000Z");

    const nextInvoice = invoiceWeek(db, { weekEnding: "2026-12-13" }, new Date("2026-12-09T18:00:00.000Z"));
    const nextLine = nextInvoice.companies.flatMap((row) => row.projects).flatMap((row) => row.workers)[0];
    assert.equal(nextLine.total, 4);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("partner daily clock times use the site zone label", async () => {
  const dir = tempDir();
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "east.worker", name: "East Worker", pin: "246810" });
    const site = createProject(db, { name: "NY Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "NY Co", ownerId: admin.id, siteLat: 40.7128, siteLng: -74.006 },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, company_id = ? WHERE id = ?").run(site.id, company.id, worker.id);
    await setCompanyPortal(db, company.id, { username: "ny.demo", pin: "135790", active: true }, "test");
    const view = await fetch(`${base}/api/portal/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ny.demo", pin: "135790" }),
    }).then((response) => response.json());
    const monday = weekStartMonday(weekEndingForInstant(new Date(), "America/New_York"));
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 8, 'no_location', 'no_location')`,
    ).run(crypto.randomUUID(), worker.id, site.id, `${monday}T11:15:00.000Z`, `${monday}T19:15:00.000Z`);
    const quick = await fetch(`${base}/api/portal/workers/${worker.id}`, {
      headers: { Authorization: `Bearer ${view.token}` },
    }).then((response) => response.json());
    const punch = (quick.thisWeek?.days || []).flatMap((day) => day.punches || [])[0];
    assert.equal(punch.timeZone, "America/New_York");
    assert.equal(formatPunchClock(punch.clockInAt, punch.timeZone), "6:15 AM ET");
    assert.equal(db.prepare("SELECT time_zone FROM projects WHERE id = ?").get(site.id).time_zone, "America/New_York");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
