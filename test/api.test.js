import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject, deleteEmployee, listEmployees } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { addDays, weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db, options);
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

async function request(base, urlPath, { method = "GET", token, body, origin, ip } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ip) headers["X-Forwarded-For"] = ip;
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

function insertClosedPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.7, -96.8, 15, ?, 'captured', 32.71, -96.81, 20, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours, clockIn, clockOut);
}

test("accounts start empty and credentials are hashed", async () => {
  const harness = await start();
  try {
    assert.equal(listEmployees(harness.db).length, 0);
    await assert.rejects(
      () => createEmployee(harness.db, { username: "ab", name: "Short", pin: "246810" }),
      /3 to 40/,
    );
    await assert.rejects(
      () => createEmployee(harness.db, { username: "crew.one", name: "Crew", pin: "1234" }),
      /6 to 8/,
    );
    await assert.rejects(
      () => createEmployee(harness.db, { username: "boss.one", name: "Boss", pin: "1234567890", role: "admin" }),
      /letter/,
    );
    const admin = await createEmployee(harness.db, {
      username: "boss.one",
      name: "Boss User",
      pin: "correct-horse",
      role: "admin",
    });
    const row = harness.db.prepare("SELECT password_hash FROM employees WHERE id = ?").get(admin.id);
    assert.match(row.password_hash, /^\$2[ab]\$/);
    assert.equal(row.password_hash.includes("correct-horse"), false);
    const removed = deleteEmployee(harness.db, "boss.one");
    assert.equal(removed.username, "boss.one");
    assert.equal(removed.active, false);
    const kept = listEmployees(harness.db);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].active, 0);
  } finally {
    await harness.close();
  }
});

test("clock locations, week math, submit, and session rules", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const worker = await createEmployee(db, {
      username: "crew.one",
      name: "Crew One",
      pin: "246810",
    });
    const other = await createEmployee(db, {
      username: "crew.two",
      name: "Crew Two",
      pin: "135790",
    });
    const project = createProject(db, { name: "Army Reserve NC" });
    const otherProject = createProject(db, { name: "Other Yard" });
    db.prepare("UPDATE employees SET assigned_project_id = ? WHERE id = ?").run(project.id, worker.id);
    const origin = base;

    const wrong = await request(base, "/api/login", {
      method: "POST",
      origin,
      body: { username: "crew.one", pin: "000000" },
    });
    assert.equal(wrong.response.status, 401);
    assert.equal(wrong.data.error, "Invalid username or PIN.");
    assert.equal(JSON.stringify(wrong.data).includes("000000"), false);

    const loggedIn = await request(base, "/api/login", {
      method: "POST",
      origin,
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(loggedIn.response.status, 200);
    assert.equal(loggedIn.response.headers.get("access-control-allow-origin"), origin);
    assert.notEqual(loggedIn.response.headers.get("access-control-allow-origin"), "*");
    const token = loggedIn.data.token;
    assert.equal(loggedIn.data.employee.id, worker.id);
    assert.equal(loggedIn.data.employee.password_hash, undefined);

    const me = await request(base, "/api/me", { token, origin });
    assert.deepEqual(Object.keys(me.data).sort(), ["id", "name", "role", "username"]);
    assert.equal(me.response.headers.get("cache-control"), "no-store");
    assert.match(me.response.headers.get("content-security-policy"), /script-src 'self'/);
    assert.equal(me.response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(me.response.headers.get("x-frame-options"), "DENY");

    const projects = await request(base, "/api/projects", { token, origin });
    assert.deepEqual(projects.data.projects, [{ id: project.id, name: "Army Reserve NC" }]);
    assert.equal(JSON.stringify(projects.data).includes("Other Yard"), false);

    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: {
        action: "in",
        projectId: otherProject.id,
        weekEnding: "2026-11-29",
        location: {
          status: "captured",
          latitude: 0,
          longitude: 0,
          accuracy: 5,
          capturedAt: new Date().toISOString(),
        },
      },
    });
    assert.equal(clockIn.response.status, 200);
    assert.equal(clockIn.data.punch.employeeId, worker.id);
    assert.equal(clockIn.data.punch.projectId, project.id);
    assert.equal(clockIn.data.week.weekEnding, weekEndingForInstant(new Date()));
    assert.equal(clockIn.data.week.projectId, project.id);
    assert.equal(clockIn.data.punch.clockInLocation.latitude, 0);
    assert.equal(clockIn.data.punch.clockInLocation.longitude, 0);

    const again = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: { action: "in", projectId: project.id, location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(again.response.status, 400);
    assert.match(again.data.error, /already clocked in/);

    db.prepare("UPDATE punches SET clock_in_at = ? WHERE id = ?").run(
      new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      clockIn.data.punch.id,
    );

    const clockOut = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: {
        action: "out",
        projectId: project.id,
        location: {
          status: "captured",
          latitude: 32.7767,
          longitude: -96.797,
          accuracy: 12,
          capturedAt: new Date().toISOString(),
        },
      },
    });
    assert.equal(clockOut.response.status, 200);
    assert.equal(clockOut.data.punch.clockOutLocation.latitude, 32.7767);
    assert.ok(clockOut.data.punch.hours > 0);
    const stored = db.prepare("SELECT * FROM punches WHERE id = ?").get(clockIn.data.punch.id);
    assert.equal(stored.employee_id, worker.id);
    assert.equal(stored.in_status, "captured");
    assert.equal(stored.in_lat, 0);
    assert.equal(stored.out_status, "captured");
    assert.equal(stored.out_lat, 32.7767);
    assert.equal(stored.out_lng, -96.797);

    const deniedIn = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: {
        action: "in",
        projectId: project.id,
        location: { status: "no_location", reason: "GPS permission was denied." },
      },
    });
    assert.equal(deniedIn.response.status, 400);
    assert.equal(deniedIn.data.error, "Clock in needs a GPS location.");
    const allowedIn = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: {
        action: "in",
        projectId: project.id,
        location: { status: "captured", latitude: 32.7767, longitude: -96.797, accuracy: 12, capturedAt: new Date().toISOString() },
      },
    });
    assert.equal(allowedIn.response.status, 200);
    const invalidOut = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: {
        action: "out",
        location: { status: "captured", latitude: 999, longitude: 10, reason: "ignored" },
      },
    });
    assert.equal(invalidOut.response.status, 200);
    const deniedRow = db.prepare("SELECT * FROM punches WHERE id = ?").get(allowedIn.data.punch.id);
    assert.equal(deniedRow.in_status, "captured");
    assert.equal(deniedRow.in_lat, 32.7767);
    assert.equal(deniedRow.out_status, "no_location");
    assert.equal(deniedRow.out_reason, "GPS reading was invalid.");
    assert.equal(deniedRow.out_lat, null);
    assert.equal(Boolean(deniedRow.in_address), true);

    const idle = await request(base, "/api/clock", {
      method: "POST",
      token,
      origin,
      body: { action: "out", location: { status: "no_location", reason: "GPS location is unavailable." } },
    });
    assert.equal(idle.response.status, 400);

    for (let day = 0; day < 6; day += 1) {
      const date = ["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28"][day];
      insertClosedPunch(db, {
        employeeId: worker.id,
        projectId: project.id,
        clockIn: `${date}T14:00:00.000Z`,
        clockOut: `${date}T22:00:00.000Z`,
        hours: 8,
      });
    }
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-06T04:00:00.000Z",
      clockOut: "2026-12-06T12:00:00.000Z",
      hours: 8,
    });

    const currentEnding = weekEndingForInstant(new Date());
    const otWeek = await request(base, `/api/week?weekEnding=2026-11-29&projectId=${otherProject.id}`, {
      token,
      origin,
    });
    assert.equal(otWeek.data.weekEnding, currentEnding);
    assert.equal(otWeek.data.projectId, project.id);
    assert.equal(otWeek.data.projectName, "Army Reserve NC");
    assert.notEqual(otWeek.data.total, 48);
    assert.equal(otWeek.data.days.some((day) => day.date === "2026-11-23"), false);
    assert.equal(JSON.stringify(otWeek.data).includes("Other Yard"), false);
    assert.equal(JSON.stringify(otWeek.data).includes("Crew Two"), false);

    const overnight = await request(base, `/api/week?weekEnding=2026-12-06&projectId=${project.id}`, { token, origin });
    assert.equal(overnight.data.weekEnding, currentEnding);
    assert.equal(overnight.data.days.some((day) => day.date === "2026-12-05"), false);

    const current = await request(base, `/api/week?weekEnding=${currentEnding}&projectId=${otherProject.id}`, {
      token,
      origin,
    });
    assert.equal(current.data.weekEnding, currentEnding);
    assert.ok(current.data.total > 0);
    assert.equal(current.data.total === 48, false);

    const missing = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      origin,
      body: { weekEnding: "2026-11-29", projectId: otherProject.id, foreman: "Someone Else", signature: "Alex Foreman" },
    });
    assert.equal(missing.response.status, 400);
    assert.match(missing.data.error, /No foreman assigned/);

    db.prepare("UPDATE employees SET assigned_foreman = ? WHERE id = ?").run("Alex Foreman", worker.id);

    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      origin,
      body: {
        weekEnding: "2026-12-09",
        projectId: otherProject.id,
        foreman: "Someone Else",
        signature: "Alex Foreman",
        signatureDate: "2026-11-29",
        employeeId: other.id,
        total: 1,
        regular: 1,
      },
    });
    assert.equal(submitted.response.status, 201);
    assert.equal(submitted.data.notes, undefined);
    assert.equal(submitted.data.weekEnding, currentEnding);
    assert.equal(submitted.data.projectId, project.id);
    assert.equal(submitted.data.foreman, "Alex Foreman");
    assert.ok(submitted.data.total > 0);
    assert.notEqual(submitted.data.total, 48);
    assert.match(submitted.data.id, /^[0-9a-f-]{36}$/i);
    const sheet = db.prepare("SELECT * FROM timesheets WHERE id = ?").get(submitted.data.id);
    assert.equal(sheet.notes, "");
    assert.equal(sheet.employee_id, worker.id);
    assert.equal(sheet.project_id, project.id);
    assert.equal(sheet.week_ending, currentEnding);
    assert.equal(sheet.foreman, "Alex Foreman");
    assert.ok(JSON.parse(sheet.days_json).punchIds.length >= 1);

    const duplicate = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      origin,
      body: {
        weekEnding: "2026-11-29",
        projectId: project.id,
        foreman: "Alex Foreman",
        signature: "Alex Foreman",
      },
    });
    assert.equal(duplicate.response.status, 409);
    assert.match(duplicate.data.error, /already submitted/);

    const otherLogin = await request(base, "/api/login", {
      method: "POST",
      origin,
      body: { username: "crew.two", pin: "135790" },
    });
    const otherWeek = await request(base, `/api/week?weekEnding=2026-11-29&projectId=${project.id}`, {
      token: otherLogin.data.token,
      origin,
    });
    assert.equal(otherWeek.data.weekEnding, currentEnding);
    assert.equal(otherWeek.data.projectId, null);
    assert.equal(otherWeek.data.total, 0);
    assert.equal(otherWeek.data.punches.length, 0);
    assert.equal(JSON.stringify(otherWeek.data).includes("Crew One"), false);
    assert.equal(JSON.stringify(otherWeek.data).includes("Army Reserve"), false);
    assert.equal(JSON.stringify(otherWeek.data).includes("Alex Foreman"), false);
    assert.notEqual(other.id, worker.id);

    const registry = await request(base, "/api/registry", { token, origin });
    assert.equal(registry.response.status, 404);
    assert.equal(JSON.stringify(registry.data).includes("Crew One"), false);
    const employees = await request(base, "/api/employees", { token, origin });
    assert.equal(employees.response.status, 404);

    const logout = await request(base, "/api/logout", { method: "POST", token, origin });
    assert.equal(logout.response.status, 200);
    const after = await request(base, "/api/me", { token, origin });
    assert.equal(after.response.status, 401);
    assert.equal(after.data.error, "Login required.");

    const fresh = await request(base, "/api/login", {
      method: "POST",
      origin,
      body: { username: "crew.one", pin: "246810" },
    });
    db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash IS NOT NULL").run(
      new Date(Date.now() - 1000).toISOString(),
    );
    const expired = await request(base, "/api/week", { token: fresh.data.token, origin });
    assert.equal(expired.response.status, 401);
    assert.match(expired.data.error, /expired/i);
  } finally {
    await harness.close();
  }
});

test("five wrong attempts lock the account and the client for 15 minutes", async () => {
  const harness = await start({ trustProxy: true });
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    await createEmployee(db, { username: "crew.two", name: "Crew Two", pin: "135790" });
    await createEmployee(db, { username: "crew.three", name: "Crew Three", pin: "112233" });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, "/api/login", {
        method: "POST",
        ip: "203.0.113.10",
        body: { username: "crew.one", pin: "999999" },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 401, `attempt ${attempt}`);
    }
    const fifth = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.10",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(fifth.response.status, 429);
    assert.match(fifth.data.error, /15 minutes/);
    assert.ok(Number(fifth.response.headers.get("retry-after")) > 60);

    const otherIp = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(otherIp.response.status, 429);

    const otherAccount = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.10",
      body: { username: "crew.two", pin: "135790" },
    });
    assert.equal(otherAccount.response.status, 429);

    db.prepare("UPDATE lockouts SET locked_until = ?").run(new Date(Date.now() - 1000).toISOString());
    const after = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.10",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(after.response.status, 200);

    for (const username of ["missing.a", "missing.b", "missing.c", "missing.d", "missing.e"]) {
      const result = await request(base, "/api/login", {
        method: "POST",
        ip: "198.51.100.8",
        body: { username, pin: "246810" },
      });
      assert.equal(result.response.status, username === "missing.e" ? 429 : 401);
    }
    const blockedClient = await request(base, "/api/login", {
      method: "POST",
      ip: "198.51.100.8",
      body: { username: "crew.three", pin: "112233" },
    });
    assert.equal(blockedClient.response.status, 429);
    const freeClient = await request(base, "/api/login", {
      method: "POST",
      ip: "198.51.100.9",
      body: { username: "crew.three", pin: "112233" },
    });
    assert.equal(freeClient.response.status, 200);

    const failures = db.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE success = 0").get().n;
    assert.ok(failures >= 10);
  } finally {
    await harness.close();
  }
});

test("overtime on two projects follows clock-in order for the assigned project", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const projectA = createProject(db, { name: "Project A" });
    const projectB = createProject(db, { name: "Project B" });
    const ending = weekEndingForInstant(new Date());
    const monday = weekStartMonday(ending);
    const tuesday = addDays(monday, 1);
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: projectA.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${tuesday}T20:00:00.000Z`,
      hours: 30,
    });
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: projectB.id,
      clockIn: `${tuesday}T15:00:00.000Z`,
      clockOut: `${addDays(tuesday, 1)}T11:00:00.000Z`,
      hours: 20,
    });
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      projectB.id,
      "Alex Foreman",
      worker.id,
    );
    const loggedIn = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const token = loggedIn.data.token;
    const week = await request(base, `/api/week?weekEnding=2026-11-29&projectId=${projectA.id}`, { token });
    assert.equal(week.data.weekEnding, ending);
    assert.equal(week.data.projectId, projectB.id);
    assert.equal(week.data.projectName, "Project B");
    assert.deepEqual(
      { total: week.data.total, regular: week.data.regular, overtime: week.data.overtime },
      { total: 20, regular: 10, overtime: 10 },
    );
    assert.equal(JSON.stringify(week.data).includes("Project A"), false);
    const listed = await request(base, "/api/projects", { token });
    assert.deepEqual(listed.data.projects, [{ id: projectB.id, name: "Project B" }]);
    const submittedB = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      body: {
        weekEnding: "2026-11-29",
        projectId: projectA.id,
        foreman: "Someone Else",
        signature: "Alex Foreman",
      },
    });
    assert.equal(submittedB.response.status, 201);
    assert.equal(submittedB.data.weekEnding, ending);
    assert.equal(submittedB.data.projectId, projectB.id);
    assert.equal(submittedB.data.foreman, "Alex Foreman");
    assert.equal(submittedB.data.regular, 10);
    assert.equal(submittedB.data.overtime, 10);
    assert.equal(submittedB.data.total, 20);
  } finally {
    await harness.close();
  }
});

test("admin week is real punches and is closed to the crew", async () => {
  const harness = await start();
  const { db, dbPath, base } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const projectA = createProject(db, { name: "Project A" });
    const projectB = createProject(db, { name: "Project B" });
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: projectA.id,
      clockIn: "2026-11-23T14:00:00.000Z",
      clockOut: "2026-11-24T20:00:00.000Z",
      hours: 30,
    });
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: projectB.id,
      clockIn: "2026-11-24T15:00:00.000Z",
      clockOut: "2026-11-25T11:00:00.000Z",
      hours: 20,
    });
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature,
         signature_date, date_submitted, regular_hours, overtime_hours, total_hours,
         days_json, submitted_at
       ) VALUES (?, ?, ?, '2026-11-29', 'Alex Foreman', '', 'Alex Foreman', '2026-11-29', '2026-11-29', 10, 10, 20, '{}', ?)`,
    ).run(crypto.randomUUID(), worker.id, projectB.id, new Date().toISOString());

    execFileSync(
      process.execPath,
      ["server/cli.js", "create-admin", "--username", "office.admin", "--name", "Office Admin", "--password", "correct-horse"],
      { cwd: path.resolve("."), env: { ...process.env, DB_PATH: dbPath }, encoding: "utf8" },
    );

    const anon = await request(base, "/api/admin/week?weekEnding=2026-11-29");
    assert.equal(anon.response.status, 401);
    assert.equal(anon.data.error, "Login required.");

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const crew = await request(base, "/api/admin/week?weekEnding=2026-11-29", { token: crewLogin.data.token });
    assert.equal(crew.response.status, 403);
    assert.equal(crew.data.error, "Administrator login required.");
    assert.equal(JSON.stringify(crew.data).includes("Project A"), false);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.data.employee.role, "admin");
    const review = await request(base, "/api/admin/week?weekEnding=2026-11-29", { token: adminLogin.data.token });
    assert.equal(review.response.status, 200);
    assert.equal(review.data.employees.length, 1);
    const person = review.data.employees[0];
    assert.equal(person.name, "Crew One");
    assert.equal(person.regular, 40);
    assert.equal(person.overtime, 10);
    assert.equal(person.total, 50);
    const first = person.projects.find((project) => project.projectName === "Project A");
    const second = person.projects.find((project) => project.projectName === "Project B");
    assert.equal(first.regular, 30);
    assert.equal(first.overtime, 0);
    assert.equal(first.foreman, null);
    assert.equal(first.punches[0].clockInLocation.latitude, 32.7);
    assert.equal(second.regular, 10);
    assert.equal(second.overtime, 10);
    assert.equal(second.foreman, "Alex Foreman");
    assert.equal(second.punches[0].clockOutLocation.longitude, -96.81);
    assert.equal(JSON.stringify(review.data).includes("password"), false);
  } finally {
    await harness.close();
  }
});

test("data endpoints reject anonymous calls and foreign origins", async () => {
  const harness = await start();
  const { base } = harness;
  try {
    const paths = [
      ["/api/me", "GET"],
      ["/api/projects", "GET"],
      ["/api/week", "GET"],
      ["/api/clock", "POST"],
      ["/api/timesheets", "POST"],
      ["/api/admin/week", "GET"],
      ["/api/admin/workers", "GET"],
      ["/api/admin/workers/00000000-0000-0000-0000-000000000000/note", "POST"],
    ];
    for (const [urlPath, method] of paths) {
      const result = await request(base, urlPath, { method, body: method === "POST" ? {} : undefined });
      assert.equal(result.response.status, 401, urlPath);
      assert.equal(result.data.error, "Login required.");
      assert.equal(result.response.headers.get("access-control-allow-origin"), null);
    }

    for (const urlPath of ["/api/registry", "/api/employees", "/api/clock-registry"]) {
      const result = await request(base, urlPath);
      assert.equal(result.response.status, 404, urlPath);
      assert.equal(JSON.stringify(result.data).includes("employees"), false);
    }

    const evil = await request(base, "/api/projects", { origin: "https://evil.example" });
    assert.equal(evil.response.status, 403);
    assert.equal(evil.response.headers.get("access-control-allow-origin"), null);

    const preflight = await request(base, "/api/login", { method: "OPTIONS", origin: base });
    assert.equal(preflight.response.status, 204);
    assert.equal(preflight.response.headers.get("access-control-allow-origin"), base);

    const html = await request(base, "/");
    assert.equal(html.response.status, 200);
    assert.doesNotMatch(html.text, /id="week-ending"/);
    assert.doesNotMatch(html.text, /<select id="project"/);
    assert.doesNotMatch(html.text, /name="foreman"/);
    assert.match(html.text, /id="week-help"/);
    assert.match(html.text, /id="admin-week"/);
    assert.match(html.text, /No project assigned yet/);
    assert.match(html.text, /No foreman assigned yet/);
    assert.doesNotMatch(html.text, /Administrator/);
    assert.doesNotMatch(html.text, /id="notes"/);
    assert.doesNotMatch(html.text, /Optional notes/);
    assert.doesNotMatch(html.text, /login-employee/);
    assert.match(html.text, /login-username/);
    assert.match(html.text, /viewport-fit=cover/);
    assert.doesNotMatch(html.text, /phone-frame|status-bar/);

    const css = await request(base, "/styles.css");
    assert.match(css.text, /font-size:\s*16px/);
    assert.match(css.text, /safe-area-inset-top/);
    assert.match(css.text, /100dvh/);

    const broken = await request(base, "/api/login", { method: "POST", origin: base, body: undefined });
    const raw = await fetch(base + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: "{",
    });
    assert.equal(raw.status, 400);
    assert.equal(broken.response.status, 400);
  } finally {
    await harness.close();
  }
});

test("a worker session only gets that worker's current week, project, and foreman", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const hidden = await createEmployee(db, { username: "crew.two", name: "Crew Two Hidden", pin: "135790" });
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const project = createProject(db, { name: "Army Reserve NC" });
    const hiddenProject = createProject(db, { name: "Hidden Yard" });
    const ending = weekEndingForInstant(new Date());
    const monday = weekStartMonday(ending);
    const saturday = addDays(monday, 5);
    const pastEnding = addDays(ending, -14);
    const pastMonday = weekStartMonday(pastEnding);
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${pastMonday}T14:00:00.000Z`,
      clockOut: `${pastMonday}T22:00:00.000Z`,
      hours: 8,
    });
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${ending}T04:00:00.000Z`,
      clockOut: `${ending}T12:00:00.000Z`,
      hours: 8,
    });
    insertClosedPunch(db, {
      employeeId: hidden.id,
      projectId: hiddenProject.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 8,
    });

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const token = workerLogin.data.token;
    assert.equal(workerLogin.data.employee.name, "Crew One");
    assert.equal(JSON.stringify(workerLogin.data).includes("Crew Two Hidden"), false);

    const blockedClock = await request(base, "/api/clock", {
      method: "POST",
      token,
      body: { action: "in", projectId: hiddenProject.id, location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(blockedClock.response.status, 400);
    assert.equal(blockedClock.data.error, "No project assigned yet. Contact the office.");

    const blockedSubmit = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      body: { weekEnding: "2026-11-29", projectId: hiddenProject.id, foreman: "Someone Else", signature: "Crew One" },
    });
    assert.equal(blockedSubmit.response.status, 400);
    assert.equal(blockedSubmit.data.error, "No project assigned yet. Contact the office.");

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const deniedList = await request(base, "/api/admin/assignments", { token });
    assert.equal(deniedList.response.status, 403);
    assert.equal(JSON.stringify(deniedList.data).includes("Crew Two Hidden"), false);
    assert.equal(JSON.stringify(deniedList.data).includes("Hidden Yard"), false);

    const assignedProject = await request(base, `/api/admin/employees/${worker.id}/assignment`, {
      method: "POST",
      token: adminToken,
      body: { projectId: project.id, foreman: "" },
    });
    assert.equal(assignedProject.response.status, 200);
    assert.equal(assignedProject.data.projectName, "Army Reserve NC");
    assert.equal(assignedProject.data.foreman, null);

    const stillNoForeman = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      body: { foreman: "Someone Else", projectId: hiddenProject.id, weekEnding: "2026-01-04", signature: "Crew One" },
    });
    assert.equal(stillNoForeman.response.status, 400);
    assert.equal(stillNoForeman.data.error, "No foreman assigned yet. Contact the office.");

    const assignedForeman = await request(base, `/api/admin/employees/${worker.id}/assignment`, {
      method: "POST",
      token: adminToken,
      body: { projectId: project.id, foreman: "Alex Foreman" },
    });
    assert.equal(assignedForeman.response.status, 200);
    assert.equal(assignedForeman.data.foreman, "Alex Foreman");

    const week = await request(base, `/api/week?weekEnding=2026-11-29&projectId=${hiddenProject.id}`, { token });
    assert.equal(week.response.status, 200);
    assert.equal(week.data.weekEnding, ending);
    assert.equal(week.data.projectId, project.id);
    assert.equal(week.data.projectName, "Army Reserve NC");
    assert.equal(week.data.foreman, "Alex Foreman");
    assert.equal(week.data.total, 8);
    assert.equal(week.data.days.find((day) => day.date === saturday).hours, 8);
    assert.equal(week.data.days.find((day) => day.date === ending).hours, 0);
    assert.equal(week.data.days.some((day) => day.date === pastMonday), false);
    assert.equal(week.data.punches.length, 1);
    const weekText = JSON.stringify(week.data);
    assert.equal(weekText.includes("Crew Two Hidden"), false);
    assert.equal(weekText.includes("Hidden Yard"), false);
    assert.equal(weekText.includes("Office Admin"), false);
    assert.equal(Array.isArray(week.data.projects), false);

    const listed = await request(base, "/api/projects", { token });
    assert.deepEqual(listed.data.projects, [{ id: project.id, name: "Army Reserve NC" }]);

    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token,
      body: {
        action: "in",
        projectId: hiddenProject.id,
        weekEnding: "2026-11-29",
        location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() },
      },
    });
    assert.equal(clockIn.response.status, 200);
    assert.equal(clockIn.data.punch.projectId, project.id);
    assert.equal(clockIn.data.punch.projectName, "Army Reserve NC");
    assert.equal(JSON.stringify(clockIn.data).includes("Hidden Yard"), false);
    assert.equal(clockIn.data.week.weekEnding, ending);

    const clockOut = await request(base, "/api/clock", {
      method: "POST",
      token,
      body: { action: "out", projectId: hiddenProject.id, location: { status: "no_location", reason: "GPS off" } },
    });
    assert.equal(clockOut.response.status, 200);
    assert.equal(clockOut.data.punch.projectId, project.id);

    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token,
      body: {
        weekEnding: "2026-11-29",
        projectId: hiddenProject.id,
        foreman: "Someone Else",
        signature: "Crew One",
      },
    });
    assert.equal(submitted.response.status, 201);
    assert.equal(submitted.data.weekEnding, ending);
    assert.equal(submitted.data.projectId, project.id);
    assert.equal(submitted.data.foreman, "Alex Foreman");
    assert.equal(JSON.stringify(submitted.data).includes("Someone Else"), false);
    assert.equal(JSON.stringify(submitted.data).includes("Hidden Yard"), false);

    const otherLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.two", pin: "135790" },
    });
    const otherWeek = await request(base, `/api/week?weekEnding=${ending}&projectId=${project.id}`, {
      token: otherLogin.data.token,
    });
    assert.equal(otherWeek.data.total, 0);
    assert.equal(otherWeek.data.projectId, null);
    assert.equal(JSON.stringify(otherWeek.data).includes("Crew One"), false);
    assert.equal(JSON.stringify(otherWeek.data).includes("Army Reserve"), false);
    assert.equal(JSON.stringify(otherWeek.data).includes("Alex Foreman"), false);

    const noHours = await request(base, `/api/admin/employees/${hidden.id}/assignment`, {
      method: "POST",
      token: adminToken,
      body: { projectId: project.id, foreman: "Pat Lee" },
    });
    assert.equal(noHours.response.status, 200);
    const emptySubmit = await request(base, "/api/timesheets", {
      method: "POST",
      token: otherLogin.data.token,
      body: { weekEnding: "2026-01-04", projectId: hiddenProject.id, foreman: "Someone Else", signature: "Pat Lee" },
    });
    assert.equal(emptySubmit.response.status, 400);
    assert.match(emptySubmit.data.error, /no hours/);

    const review = await request(base, `/api/admin/week?weekEnding=${pastEnding}`, { token: adminToken });
    assert.equal(review.response.status, 200);
    assert.equal(review.data.weekEnding, pastEnding);
    const person = review.data.employees.find((row) => row.name === "Crew One");
    assert.equal(person.total, 8);

    const activity = await request(base, "/api/admin/activity?limit=20", { token: adminToken });
    const assignments = activity.data.entries.filter((entry) => entry.action === "employee.assign");
    assert.ok(assignments.length >= 2);
    assert.equal(assignments.some((entry) => entry.after?.foreman === "Alex Foreman"), true);
    assert.equal(assignments.some((entry) => entry.after?.projectName === "Army Reserve NC"), true);
    assert.equal(JSON.stringify(activity.data).includes("correct-horse"), false);
    assert.equal(JSON.stringify(activity.data).includes("246810"), false);

    const agent = await request(base, "/api/agent/commands", {
      method: "POST",
      token,
      body: { command: "employee.update", args: { username: "crew.two", name: "Stolen", active: true } },
    });
    assert.equal(agent.response.status, 401);
    assert.equal(JSON.stringify(agent.data).includes("Crew Two Hidden"), false);
    assert.notEqual(admin.id, worker.id);
  } finally {
    await harness.close();
  }
});
