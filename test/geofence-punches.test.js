import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { geocodeAddress } from "../server/geocode.js";
import {
  DEFAULT_GEOFENCE_RADIUS_FT,
  formatDistanceFeet,
  haversineFeet,
  siteCheck,
} from "../server/geofence.js";
import { outNow } from "../server/dashboard.js";
import { readMapTile } from "../server/map-tile.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-geo-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    dir,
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
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

test("haversine distance and on-site flags use feet", () => {
  const site = { lat: 32.7767, lng: -96.797, radiusFt: 500 };
  const near = haversineFeet(32.7767, -96.797, 32.77685, -96.797);
  assert.ok(near > 40 && near < 80, `expected a short walk, got ${near}`);
  const far = haversineFeet(32.7767, -96.797, 32.79, -96.797);
  assert.ok(far > 4000 && far < 6000, `expected about a mile, got ${far}`);
  assert.equal(formatDistanceFeet(120.4), "120 ft");
  assert.equal(formatDistanceFeet(820), "820 ft");
  assert.equal(formatDistanceFeet(7392), "1.4 mi");

  const onSite = siteCheck({ status: "captured", latitude: 32.77685, longitude: -96.797 }, site);
  assert.equal(onSite.status, "on_site");
  assert.match(onSite.badge, /^On-site · \d+ ft$/);

  const offSite = siteCheck({ status: "captured", latitude: 32.79, longitude: -96.797 }, site);
  assert.equal(offSite.status, "off_site");
  assert.match(offSite.badge, /^Off-site · /);

  assert.equal(siteCheck({ status: "no_location", latitude: null, longitude: null }, site), null);
  assert.equal(siteCheck({ status: "captured", latitude: 32.7767, longitude: -96.797 }, { lat: null, lng: null }), null);
  assert.equal(DEFAULT_GEOFENCE_RADIUS_FT, 500);
});

test("additive company geofence migration leaves existing punches and clock-ins untouched", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-geo-mig-"));
  const dbPath = path.join(dir, "legacy.sqlite");
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('employee', 'admin')),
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
      updated_at TEXT NOT NULL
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
      out_captured_at TEXT
    );
  `);
  raw.prepare(
    `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
     VALUES ('admin-1', 'office.admin', 'Office Admin', 'hash', 'admin', 1, '2026-01-01T00:00:00.000Z')`,
  ).run();
  raw.prepare(
    `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
     VALUES ('worker-1', 'crew.one', 'Crew One', 'hash', 'employee', 1, '2026-01-01T00:00:00.000Z')`,
  ).run();
  raw.prepare(
    `INSERT INTO companies (id, name, contact_name, phone, city, address, active, owner_id, created_at, updated_at)
     VALUES ('co-1', 'North Co', 'Pat', '', 'Dallas', '100 Main', 1, 'admin-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
  ).run();
  raw.prepare(
    `INSERT INTO projects (id, name, active, created_at) VALUES ('site-1', 'North Yard', 1, '2026-01-01T00:00:00.000Z')`,
  ).run();
  raw.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, out_status
     ) VALUES ('punch-open', 'worker-1', 'site-1', '2026-12-12T15:00:00.000Z', NULL, NULL, 'captured', 32.7767, -96.797, NULL)`,
  ).run();
  raw.close();

  const db = openDatabase(dbPath);
  const columns = db.prepare("PRAGMA table_info(companies)").all().map((column) => column.name);
  assert.equal(columns.includes("site_lat"), true);
  assert.equal(columns.includes("site_lng"), true);
  assert.equal(columns.includes("geofence_radius_ft"), true);
  const company = db.prepare("SELECT name, address, site_lat, site_lng, geofence_radius_ft FROM companies WHERE id = 'co-1'").get();
  assert.equal(company.name, "North Co");
  assert.equal(company.address, "100 Main");
  assert.equal(company.site_lat, null);
  assert.equal(company.site_lng, null);
  const punch = db.prepare("SELECT clock_in_at, clock_out_at, in_lat, in_lng FROM punches WHERE id = 'punch-open'").get();
  assert.equal(punch.clock_in_at, "2026-12-12T15:00:00.000Z");
  assert.equal(punch.clock_out_at, null);
  assert.equal(punch.in_lat, 32.7767);
  assert.equal(punch.in_lng, -96.797);
  db.close();

  const again = openDatabase(dbPath);
  const againPunch = again.prepare("SELECT in_lat, clock_out_at FROM punches WHERE id = 'punch-open'").get();
  assert.equal(againPunch.in_lat, 32.7767);
  assert.equal(againPunch.clock_out_at, null);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("admin week and out-now payloads flag on-site and off-site punches without blocking clock-in", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "North Yard" });
    const company = createCompany(
      db,
      {
        name: "North Co",
        ownerId: admin.id,
        address: "100 Main St",
        city: "Dallas",
        siteLat: 32.7767,
        siteLng: -96.797,
      },
      "test",
    );
    assert.equal(company.geofenceRadiusFt, 500);
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, company_id = ? WHERE id = ?").run(
      project.id,
      company.id,
      worker.id,
    );

    const listed = await request(base, "/api/admin/companies?scope=all", {
      token: (await request(base, "/api/login", { method: "POST", body: { username: "office.admin", pin: "correct-horse" } })).data.token,
    });
    const listedCompany = listed.data.companies.find((row) => row.id === company.id);
    assert.equal(listedCompany.siteLat, 32.7767);
    assert.equal(listedCompany.siteLng, -96.797);
    assert.equal(listedCompany.geofenceRadiusFt, 500);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const farIn = await request(base, "/api/clock", {
      method: "POST",
      token: workerLogin.data.token,
      body: {
        action: "in",
        location: { status: "captured", latitude: 32.79, longitude: -96.797, accuracy: 10 },
      },
    });
    assert.equal(farIn.response.status, 200);
    assert.equal(farIn.data.punch.clockInLocation.latitude, 32.79);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const live = await request(base, "/api/admin/out?scope=all", { token: adminToken });
    const openWorker = live.data.groups[0].sites[0].workers[0];
    assert.equal(openWorker.location.mapUrl, "https://www.google.com/maps?q=32.79,-96.797");
    assert.equal(openWorker.siteCheck.status, "off_site");
    assert.match(openWorker.siteCheck.badge, /^Off-site · /);

    const farOut = await request(base, "/api/clock", {
      method: "POST",
      token: workerLogin.data.token,
      body: {
        action: "out",
        location: { status: "captured", latitude: 32.77672, longitude: -96.797, accuracy: 8 },
      },
    });
    assert.equal(farOut.response.status, 200);

    const review = await request(base, "/api/admin/week", { token: adminToken });
    const punch = review.data.employees[0].projects[0].punches[0];
    assert.equal(punch.clockInSite.status, "off_site");
    assert.equal(punch.clockOutSite.status, "on_site");
    assert.equal(punch.clockInLocation.latitude, 32.79);
    assert.equal(punch.clockOutLocation.latitude, 32.77672);

    const crewWeek = await request(base, "/api/week", { token: workerLogin.data.token });
    assert.equal(crewWeek.data.punches[0].clockInSite.status, "off_site");
    assert.equal(crewWeek.data.punches[0].clockOutSite.status, "on_site");
    assert.equal(JSON.stringify(crewWeek.data).includes("32.79"), true);

    const nowPayload = outNow(db, { scope: "all", viewerId: admin.id });
    assert.equal(nowPayload.openCount, 0);
  } finally {
    await harness.close();
  }
});

test("office can edit times, clock a worker out, and add a missed punch", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "mario.lopez", name: "Mario Lopez", pin: "246810" });
    const project = createProject(db, { name: "North Yard", ownerId: admin.id });
    db.prepare("UPDATE employees SET assigned_project_id = ? WHERE id = ?").run(project.id, worker.id);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "mario.lopez", pin: "246810" },
    });
    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token: workerLogin.data.token,
      body: {
        action: "in",
        location: { status: "captured", latitude: 32.7767, longitude: -96.797, accuracy: 10 },
      },
    });
    assert.equal(clockIn.response.status, 200);
    const punchId = clockIn.data.punch.id;

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;

    const edited = await request(base, `/api/admin/punches/${punchId}/edit`, {
      method: "POST",
      token,
      body: { clockInAt: "2026-12-21T14:00:00.000Z", note: "Office corrected the clock-in" },
    });
    assert.equal(edited.response.status, 200);
    assert.equal(db.prepare("SELECT clock_in_at FROM punches WHERE id = ?").get(punchId).clock_in_at, "2026-12-21T14:00:00.000Z");

    const clockedOut = await request(base, `/api/admin/punches/${punchId}/clock-out`, {
      method: "POST",
      token,
      body: { clockOutAt: "2026-12-21T22:00:00.000Z", note: "Forgot to clock out" },
    });
    assert.equal(clockedOut.response.status, 200);
    const closed = db.prepare("SELECT clock_out_at, hours, out_status FROM punches WHERE id = ?").get(punchId);
    assert.equal(closed.clock_out_at, "2026-12-21T22:00:00.000Z");
    assert.equal(closed.hours, 8);
    assert.equal(closed.out_status, "no_location");

    const missed = await request(base, "/api/admin/punches", {
      method: "POST",
      token,
      body: {
        employeeId: worker.id,
        projectId: project.id,
        clockInAt: "2026-12-22T14:00:00.000Z",
        clockOutAt: "2026-12-22T18:00:00.000Z",
        note: "Missed morning punch",
      },
    });
    assert.equal(missed.response.status, 201);
    assert.equal(missed.data.hours, 4);
    assert.equal(missed.data.weeklyTotal, 12);

    const review = await request(base, "/api/admin/week?weekEnding=2026-12-25", { token });
    const person = review.data.employees.find((row) => row.name === "Mario Lopez");
    assert.equal(person.total, 12);
    assert.equal(person.projects[0].punches.length, 2);

    const regularInvoice = await request(base, "/api/admin/invoice?weekEnding=2026-12-25", { token });
    assert.equal(regularInvoice.response.status, 403);
    await createEmployee(db, {
      username: "p.mireles",
      name: "Patrick Mireles",
      pin: "correct-horse",
      role: "admin",
    });
    const superLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "p.mireles", pin: "correct-horse" },
    });
    const invoice = await request(base, "/api/admin/invoice?weekEnding=2026-12-25", { token: superLogin.data.token });
    assert.equal(invoice.response.status, 200);
    const invoiceText = JSON.stringify(invoice.data);
    assert.equal(invoiceText.includes("Mario Lopez"), true);

    const activity = await request(base, "/api/admin/activity?limit=20", { token });
    const actions = activity.data.entries.map((entry) => entry.action);
    assert.equal(actions.includes("punch.correct"), true);
    assert.equal(actions.includes("punch.add"), true);
    const added = activity.data.entries.find((entry) => entry.action === "punch.add");
    assert.equal(added.actor, "Office Admin (office.admin)");
    assert.equal(added.after.name, "Mario Lopez");
    assert.equal(added.after.reason, "Missed morning punch");
    const corrected = activity.data.entries.find((entry) => entry.action === "punch.correct");
    assert.equal(corrected.before.name, "Mario Lopez");
    assert.ok(corrected.before.clockInAt);
    assert.ok(corrected.after.clockInAt);
  } finally {
    await harness.close();
  }
});

test("map tile proxy rejects bad coordinates and keeps a real PNG", async () => {
  await assert.rejects(() => readMapTile("16", "nope", "1"), /Map tile is invalid/);
  const tile = await readMapTile("16", "15146", "26446", async () => ({
    ok: true,
    arrayBuffer: async () => Uint8Array.from({ length: 256 }, (_, i) => i).buffer,
  }));
  assert.equal(tile.contentType, "image/png");
  assert.equal(tile.buffer.length, 256);
});

test("address lookup uses Nominatim and fails cleanly when nothing is found", async () => {
  const found = await geocodeAddress(
    { address: "100 Main St", city: "Dallas" },
    async () => ({
      ok: true,
      json: async () => [{ lat: "32.7767", lon: "-96.7970", display_name: "100 Main St, Dallas" }],
    }),
  );
  assert.equal(found.latitude, 32.7767);
  assert.equal(found.longitude, -96.797);

  await assert.rejects(
    () => geocodeAddress({ address: "nowhere" }, async () => ({ ok: true, json: async () => [] })),
    /No coordinates were found/,
  );
  await assert.rejects(
    () => geocodeAddress({ address: "100 Main" }, async () => {
      throw new Error("offline");
    }),
    /Could not look up that address/,
  );
});
