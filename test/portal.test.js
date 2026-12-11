import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { createClientAccount } from "../server/portal.js";

const repoRoot = path.resolve(".");
const WEEK = "2026-12-13";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-"));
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

function insertClosedPunch(db, { employeeId, projectId, clockIn, hours }) {
  const clockOut = new Date(Date.parse(clockIn) + hours * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.701, -96.801, 15, ?, 'captured', 32.702, -96.802, 20, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours, clockIn, clockOut);
}

const WEEK_KEYS = new Set([
  "company",
  "id",
  "name",
  "weekEnding",
  "weekStart",
  "timeZone",
  "projects",
  "regular",
  "overtime",
  "total",
  "workers",
]);

function assertWeekShape(value, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertWeekShape(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      assert.ok(WEEK_KEYS.has(key), `${path} has unexpected field ${key}`);
      assertWeekShape(child, `${path}.${key}`);
    }
  }
}

function assertHidden(text, needles) {
  for (const needle of needles) {
    assert.equal(text.includes(needle), false, `response leaked ${needle}`);
  }
}

test("a client sees only their company and cannot use crew or admin routes", async () => {
  const harness = await start();
  const { db, dbPath, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const ava = await createEmployee(db, { username: "ava.north", name: "Ava North", pin: "246810" });
    const casey = await createEmployee(db, { username: "casey.shared", name: "Casey Shared", pin: "135790" });
    const ben = await createEmployee(db, { username: "ben.south", name: "Ben South", pin: "112233" });
    const dana = await createEmployee(db, { username: "dana.old", name: "Dana Old", pin: "121212" });
    const companyA = createCompany(
      db,
      {
        name: "ZZ Test Client A",
        ownerId: admin.id,
        contactName: "Hidden Contact A",
        phone: "214-555-0101",
        address: "9 Secret Ave",
        city: "Dallas",
      },
      "cli",
    );
    const companyB = createCompany(
      db,
      {
        name: "ZZ Test Client B",
        ownerId: admin.id,
        contactName: "Hidden Contact B",
        phone: "214-555-0199",
        address: "8 Secret Ave",
        city: "Dallas",
      },
      "cli",
    );
    const northDock = createProject(db, { name: "North Dock", ownerId: admin.id, companyId: companyA.id });
    const northYard = createProject(db, { name: "North Yard", ownerId: admin.id, companyId: companyA.id });
    const northQuiet = createProject(db, { name: "North Quiet", ownerId: admin.id, companyId: companyA.id });
    const northOld = createProject(db, { name: "North Old", ownerId: admin.id, companyId: companyA.id });
    const northClosed = createProject(db, { name: "North Closed", ownerId: admin.id, companyId: companyA.id });
    const southPlant = createProject(db, { name: "South Plant", ownerId: admin.id, companyId: companyB.id });
    const southGate = createProject(db, { name: "South Gate", ownerId: admin.id, companyId: companyB.id });
    db.prepare("UPDATE projects SET active = 0 WHERE id = ?").run(northOld.id);
    db.prepare("UPDATE projects SET active = 0 WHERE id = ?").run(northClosed.id);

    insertClosedPunch(db, {
      employeeId: ava.id,
      projectId: northDock.id,
      clockIn: "2026-12-07T14:00:00.000Z",
      hours: 30,
    });
    insertClosedPunch(db, {
      employeeId: ava.id,
      projectId: northYard.id,
      clockIn: "2026-12-08T15:00:00.000Z",
      hours: 20,
    });
    insertClosedPunch(db, {
      employeeId: casey.id,
      projectId: southPlant.id,
      clockIn: "2026-12-07T13:00:00.000Z",
      hours: 40,
    });
    insertClosedPunch(db, {
      employeeId: casey.id,
      projectId: northDock.id,
      clockIn: "2026-12-09T14:00:00.000Z",
      hours: 8,
    });
    insertClosedPunch(db, {
      employeeId: ben.id,
      projectId: southPlant.id,
      clockIn: "2026-12-10T14:00:00.000Z",
      hours: 12,
    });
    insertClosedPunch(db, {
      employeeId: dana.id,
      projectId: northOld.id,
      clockIn: "2026-12-07T16:00:00.000Z",
      hours: 4,
    });
    db.prepare(
      `INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at)
       VALUES (?, ?, 22.5, '2026-12-07', ?)`,
    ).run(crypto.randomUUID(), ava.id, new Date().toISOString());
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature,
         signature_date, date_submitted, regular_hours, overtime_hours, total_hours,
         days_json, submitted_at
       ) VALUES (?, ?, ?, ?, 'Hidden Foreman', 'foreman-only note about pay', 'Hidden Foreman', ?, ?, 30, 0, 30, '{}', ?)`,
    ).run(
      crypto.randomUUID(),
      ava.id,
      northDock.id,
      WEEK,
      WEEK,
      WEEK,
      new Date().toISOString(),
    );

    const created = cli(dbPath, [
      "create-client",
      "--company",
      "ZZ Test Client A",
      "--username",
      "client.a",
      "--password",
      "portal-pass-a",
      "--name",
      "Client A Office",
    ]);
    assert.match(created, /Created client client\.a/);
    assert.equal(created.includes("portal-pass-a"), false);
    cli(dbPath, [
      "create-client",
      "--company",
      "ZZ Test Client B",
      "--username",
      "client.b",
      "--password",
      "portal-pass-b",
      "--name",
      "Client B Office",
    ]);
    const listed = cli(dbPath, ["list-clients"]);
    assert.match(listed, /client\.a\tClient A Office\tZZ Test Client A/);
    assert.match(listed, /client\.b\tClient B Office\tZZ Test Client B/);
    const audit = db.prepare("SELECT after_json FROM admin_audit WHERE action = 'client.create'").all();
    assert.equal(audit.length, 2);
    assert.equal(JSON.stringify(audit).includes("portal-pass"), false);
    const hash = db.prepare("SELECT password_hash FROM client_accounts WHERE username = 'client.a'").get();
    assert.match(hash.password_hash, /^\$2[ab]\$/);
    assert.equal(hash.password_hash.includes("portal-pass-a"), false);

    await assert.rejects(
      () => createClientAccount(db, { company: "ZZ Test Client A", username: "client.a", password: "portal-pass-a" }),
      /already exists/,
    );
    await assert.rejects(
      () => createClientAccount(db, { company: "ZZ Test Client A", username: "ava.north", password: "portal-pass-a" }),
      /already exists/,
    );
    await assert.rejects(
      () => createEmployee(db, { username: "client.a", name: "Nope", pin: "246810" }),
      /already exists/,
    );
    await assert.rejects(
      () => createClientAccount(db, { company: "ZZ Test Client A", username: "weak.client", password: "1234567890" }),
      /letter/,
    );

    const missing = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "client.a", password: "wrong-password" },
    });
    assert.equal(missing.response.status, 401);
    assert.equal(missing.data.error, "Invalid username or password.");
    assert.equal(JSON.stringify(missing.data).includes("portal-pass"), false);

    const loggedIn = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "client.a", password: "portal-pass-a", companyId: companyB.id },
    });
    assert.equal(loggedIn.response.status, 200);
    assert.equal(loggedIn.data.client.company.id, companyA.id);
    assert.equal(loggedIn.data.client.company.name, "ZZ Test Client A");
    assert.deepEqual(Object.keys(loggedIn.data).sort(), ["client", "expiresAt", "token"]);
    assert.deepEqual(Object.keys(loggedIn.data.client).sort(), ["company", "id", "name", "username"]);
    assert.equal(loggedIn.data.client.password_hash, undefined);
    const tokenA = loggedIn.data.token;

    const me = await request(base, "/api/portal/me", { token: tokenA });
    assert.equal(me.response.status, 200);
    assert.equal(me.response.headers.get("cache-control"), "no-store");
    assert.equal(me.data.company.name, "ZZ Test Client A");
    assert.equal(me.data.name, "Client A Office");

    const guessed = [
      `companyId=${companyB.id}`,
      `projectId=${southPlant.id}`,
      `employeeId=${ben.id}`,
      `company=${encodeURIComponent("ZZ Test Client B")}`,
    ].join("&");
    const week = await request(base, `/api/portal/week?weekEnding=${WEEK}&${guessed}`, { token: tokenA });
    assert.equal(week.response.status, 200);
    assertWeekShape(week.data);
    assert.equal(week.data.company.id, companyA.id);
    assert.equal(week.data.company.name, "ZZ Test Client A");
    assert.equal(week.data.weekEnding, WEEK);
    assert.equal(week.data.weekStart, "2026-12-07");
    assert.deepEqual(
      week.data.projects.map((project) => project.name),
      ["North Dock", "North Old", "North Quiet", "North Yard"],
    );
    const dock = week.data.projects.find((project) => project.name === "North Dock");
    assert.deepEqual(
      { regular: dock.regular, overtime: dock.overtime, total: dock.total },
      { regular: 30, overtime: 8, total: 38 },
    );
    assert.deepEqual(
      dock.workers,
      [
        { name: "Ava North", regular: 30, overtime: 0, total: 30 },
        { name: "Casey Shared", regular: 0, overtime: 8, total: 8 },
      ],
    );
    const yard = week.data.projects.find((project) => project.name === "North Yard");
    assert.deepEqual(yard.workers, [{ name: "Ava North", regular: 10, overtime: 10, total: 20 }]);
    const old = week.data.projects.find((project) => project.name === "North Old");
    assert.deepEqual(old.workers, [{ name: "Dana Old", regular: 4, overtime: 0, total: 4 }]);
    const quiet = week.data.projects.find((project) => project.name === "North Quiet");
    assert.deepEqual(quiet.workers, []);
    assert.deepEqual(
      { regular: quiet.regular, overtime: quiet.overtime, total: quiet.total },
      { regular: 0, overtime: 0, total: 0 },
    );
    assertHidden(week.text, [
      "ZZ Test Client B",
      "South Plant",
      "South Gate",
      "Ben South",
      "North Closed",
      "Hidden Contact",
      "214-555-0101",
      "214-555-0199",
      "9 Secret Ave",
      "8 Secret Ave",
      "foreman-only note",
      "Hidden Foreman",
      "22.5",
      "32.701",
      "-96.801",
      "32.702",
      "-96.802",
      "ava.north",
      "casey.shared",
      "ben.south",
      "246810",
      "portal-pass",
      "hourly",
      "payRate",
      "pay_rate",
      "billRate",
      "bill_rate",
      "latitude",
      "longitude",
      "password",
      "notes",
    ]);

    const direct = await request(base, `/api/portal/companies/${companyB.id}`, { token: tokenA });
    assert.equal(direct.response.status, 404);
    assert.equal(direct.text.includes("South Plant"), false);
    const directProject = await request(base, `/api/portal/projects/${southPlant.id}`, { token: tokenA });
    assert.equal(directProject.response.status, 404);

    const clientB = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "client.b", password: "portal-pass-b" },
    });
    const tokenB = clientB.data.token;
    const weekB = await request(base, `/api/portal/week?weekEnding=${WEEK}&companyId=${companyA.id}&projectId=${northDock.id}`, {
      token: tokenB,
    });
    assert.equal(weekB.data.company.name, "ZZ Test Client B");
    assert.deepEqual(
      weekB.data.projects.map((project) => project.name),
      ["South Gate", "South Plant"],
    );
    const plant = weekB.data.projects.find((project) => project.name === "South Plant");
    assert.deepEqual(
      plant.workers,
      [
        { name: "Ben South", regular: 12, overtime: 0, total: 12 },
        { name: "Casey Shared", regular: 40, overtime: 0, total: 40 },
      ],
    );
    assertHidden(weekB.text, ["ZZ Test Client A", "North Dock", "Ava North", "Dana Old", "22.5", "32.701"]);

    const crewPaths = [
      ["/api/me", "GET"],
      ["/api/projects", "GET"],
      ["/api/week", "GET"],
      ["/api/week?weekEnding=2026-12-13&projectId=" + southPlant.id, "GET"],
      ["/api/clock", "POST"],
      ["/api/timesheets", "POST"],
      ["/api/logout", "POST"],
      ["/api/admin/week", "GET"],
      ["/api/admin/week?weekEnding=2026-12-13", "GET"],
      ["/api/admin/out", "GET"],
      ["/api/admin/companies", "GET"],
      ["/api/admin/activity", "GET"],
      ["/api/admin/password", "POST"],
    ];
    for (const [urlPath, method] of crewPaths) {
      const denied = await request(base, urlPath, {
        method,
        token: tokenA,
        body: method === "POST" ? { companyId: companyB.id, projectId: southPlant.id } : undefined,
      });
      assert.equal(denied.response.status, 401, urlPath);
      assert.equal(denied.data.error, "Login required.");
      assertHidden(denied.text, ["South Plant", "North Dock", "Ava North", "22.5", "32.701"]);
    }

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "ava.north", pin: "246810" },
    });
    assert.equal(crewLogin.response.status, 200);
    assert.equal(crewLogin.data.employee.role, "employee");
    const crewProjects = await request(base, "/api/projects", { token: crewLogin.data.token });
    const crewNames = crewProjects.data.projects.map((project) => project.name).sort();
    assert.deepEqual(crewNames, ["North Dock", "North Quiet", "North Yard", "South Gate", "South Plant"]);
    const crewOnPortal = await request(base, `/api/portal/week?weekEnding=${WEEK}`, { token: crewLogin.data.token });
    assert.equal(crewOnPortal.response.status, 401);
    const clientOnCrew = await request(base, "/api/login", {
      method: "POST",
      body: { username: "client.a", pin: "portal-pass-a" },
    });
    assert.equal(clientOnCrew.response.status, 401);
    assert.equal(clientOnCrew.data.error, "Invalid username or PIN.");

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    const review = await request(base, `/api/admin/week?weekEnding=${WEEK}`, { token: adminLogin.data.token });
    assert.equal(review.response.status, 200);
    assert.equal(review.text.includes("32.701"), true);
    const adminOnPortal = await request(base, "/api/portal/me", { token: adminLogin.data.token });
    assert.equal(adminOnPortal.response.status, 401);

    const badWeek = await request(base, "/api/portal/week?weekEnding=2026-12-12", { token: tokenA });
    assert.equal(badWeek.response.status, 400);

    const logout = await request(base, "/api/portal/logout", { method: "POST", token: tokenA });
    assert.equal(logout.response.status, 200);
    const afterLogout = await request(base, "/api/portal/week", { token: tokenA });
    assert.equal(afterLogout.response.status, 401);

    db.prepare("UPDATE client_accounts SET active = 0 WHERE username = 'client.b'").run();
    db.prepare("UPDATE client_sessions SET revoked_at = NULL WHERE client_account_id = (SELECT id FROM client_accounts WHERE username = 'client.b')").run();
    const inactiveSession = await request(base, "/api/portal/me", { token: tokenB });
    assert.equal(inactiveSession.response.status, 401);
    const inactiveLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "client.b", password: "portal-pass-b" },
    });
    assert.equal(inactiveLogin.response.status, 401);

    const page = await request(base, "/portal");
    assert.equal(page.response.status, 200);
    assert.match(page.text, /Client portal/);
    assert.match(page.text, /login-password/);
    assert.match(page.text, /styles\.css/);
    assert.doesNotMatch(page.text, /pay rate|hourly|South Plant|ZZ Test Client/i);
    const home = await request(base, "/");
    assert.equal(home.response.status, 200);
    assert.doesNotMatch(home.text, /Client portal/);
    const script = await request(base, "/portal.js");
    assert.match(script.text, /\/api\/portal\/week/);
    assert.doesNotMatch(script.text, /companyId/);
  } finally {
    await harness.close();
  }
});

test("five wrong client passwords lock the account", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    createCompany(db, { name: "ZZ Test Client A", ownerId: admin.id }, "cli");
    await createClientAccount(db, {
      company: "ZZ Test Client A",
      username: "client.a",
      password: "portal-pass-a",
      name: "Client A Office",
    });
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, "/api/portal/login", {
        method: "POST",
        body: { username: "client.a", password: `guess-${attempt}-xx` },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 401, `attempt ${attempt}`);
    }
    const locked = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "client.a", password: "portal-pass-a" },
    });
    assert.equal(locked.response.status, 429);
    assert.match(locked.data.error, /Too many attempts/);
    const stored = db.prepare(
      "SELECT employee_id FROM login_attempts WHERE username = 'client.a' AND success = 0",
    ).all();
    assert.ok(stored.length >= 5);
    assert.equal(stored.every((row) => row.employee_id == null), true);
  } finally {
    await harness.close();
  }
});
