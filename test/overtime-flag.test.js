import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { addDays, weekEndingForInstant, weekStartMonday } from "../server/time.js";
import { overtimeBadgeLabel } from "../public/admin.js";
import { setLang } from "../public/i18n.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-ot-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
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

function insertClosedPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.7, -96.8, 15, ?, 'captured', 32.71, -96.81, 20, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours, clockIn, clockOut);
}

function insertOpenPunch(db, { employeeId, projectId, clockIn }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, in_reason
     ) VALUES (?, ?, ?, ?, NULL, NULL, 'no_location', 'GPS off')`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn);
}

function listedWorkers(payload) {
  const workers = [];
  for (const group of payload.groups || []) {
    for (const site of group.sites || []) workers.push(...site.workers);
  }
  return workers;
}

test("overtime badge label is empty at zero and shows the overtime hours", () => {
  assert.equal(overtimeBadgeLabel(0), "");
  assert.equal(overtimeBadgeLabel(0.25), "Overtime 0.25 h");
  assert.equal(overtimeBadgeLabel(4.5), "Overtime 4.5 h");
  setLang("es");
  try {
    assert.equal(overtimeBadgeLabel(0.25), "Tiempo extra 0.25 h");
    assert.equal(overtimeBadgeLabel(4.5), "Tiempo extra 4.5 h");
    assert.equal(overtimeBadgeLabel(0), "");
  } finally {
    setLang("en");
  }
});

test("admin overtime flag uses the weekly total and does not block clock or submit", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const exact = await createEmployee(db, { username: "exact.forty", name: "Exact Forty", pin: "246810" });
    const quarter = await createEmployee(db, { username: "quarter.over", name: "Quarter Over", pin: "246811" });
    const split = await createEmployee(db, { username: "split.jobs", name: "Split Jobs", pin: "246812" });
    const submitter = await createEmployee(db, { username: "submit.over", name: "Submit Over", pin: "246813" });
    const projectA = createProject(db, { name: "North Lot", ownerId: admin.id });
    const projectB = createProject(db, { name: "South Lot", ownerId: admin.id });
    const ending = weekEndingForInstant(new Date());
    const monday = weekStartMonday(ending);
    const tuesday = addDays(monday, 1);
    const openAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

    insertClosedPunch(db, {
      employeeId: exact.id,
      projectId: projectA.id,
      clockIn: `${addDays(ending, -7)}T18:00:00.000Z`,
      clockOut: `${addDays(ending, -7)}T23:00:00.000Z`,
      hours: 50,
    });
    insertClosedPunch(db, {
      employeeId: exact.id,
      projectId: projectA.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${tuesday}T07:00:00.000Z`,
      hours: 40,
    });
    insertClosedPunch(db, {
      employeeId: quarter.id,
      projectId: projectA.id,
      clockIn: `${monday}T15:30:00.000Z`,
      clockOut: `${tuesday}T08:00:00.000Z`,
      hours: 40.25,
    });
    insertClosedPunch(db, {
      employeeId: split.id,
      projectId: projectA.id,
      clockIn: `${monday}T16:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 22.5,
    });
    insertClosedPunch(db, {
      employeeId: split.id,
      projectId: projectB.id,
      clockIn: `${tuesday}T15:00:00.000Z`,
      clockOut: `${tuesday}T23:00:00.000Z`,
      hours: 22,
    });
    insertClosedPunch(db, {
      employeeId: submitter.id,
      projectId: projectA.id,
      clockIn: `${monday}T17:00:00.000Z`,
      clockOut: `${tuesday}T11:00:00.000Z`,
      hours: 42,
    });
    for (const employeeId of [exact.id, quarter.id, split.id]) {
      insertOpenPunch(db, { employeeId, projectId: projectA.id, clockIn: openAt });
    }
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      projectA.id,
      "Alex Foreman",
      submitter.id,
    );

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    const adminToken = adminLogin.data.token;

    const assignments = await request(base, "/api/admin/assignments", { token: adminToken });
    assert.equal(assignments.response.status, 200);
    const assigned = Object.fromEntries(assignments.data.workers.map((worker) => [worker.name, worker]));
    assert.equal(assigned["Exact Forty"].weeklyOvertime, 0);
    assert.equal(overtimeBadgeLabel(assigned["Exact Forty"].weeklyOvertime), "");
    assert.equal(assigned["Quarter Over"].weeklyOvertime, 0.25);
    assert.equal(overtimeBadgeLabel(assigned["Quarter Over"].weeklyOvertime), "Overtime 0.25 h");
    assert.equal(assigned["Split Jobs"].weeklyOvertime, 4.5);
    assert.equal(overtimeBadgeLabel(assigned["Split Jobs"].weeklyOvertime), "Overtime 4.5 h");

    const review = await request(base, `/api/admin/week?weekEnding=${ending}`, { token: adminToken });
    assert.equal(review.response.status, 200);
    const reviewed = Object.fromEntries(review.data.employees.map((worker) => [worker.name, worker]));
    assert.equal(reviewed["Exact Forty"].total, 40);
    assert.equal(reviewed["Exact Forty"].overtime, 0);
    assert.equal(overtimeBadgeLabel(reviewed["Exact Forty"].overtime), "");
    assert.equal(reviewed["Quarter Over"].total, 40.25);
    assert.equal(reviewed["Quarter Over"].overtime, 0.25);
    assert.equal(overtimeBadgeLabel(reviewed["Quarter Over"].overtime), "Overtime 0.25 h");
    const splitReview = reviewed["Split Jobs"];
    assert.equal(splitReview.total, 44.5);
    assert.equal(splitReview.overtime, 4.5);
    assert.equal(overtimeBadgeLabel(splitReview.overtime), "Overtime 4.5 h");
    const projectTotals = splitReview.projects.map((project) => project.total).sort((a, b) => a - b);
    assert.deepEqual(projectTotals, [22, 22.5]);
    assert.equal(
      Math.round(projectTotals.reduce((sum, hours) => sum + hours, 0) * 100) / 100,
      44.5,
    );
    assert.ok(splitReview.projects.every((project) => project.total <= 40));

    const out = await request(base, "/api/admin/out?scope=all", { token: adminToken });
    assert.equal(out.response.status, 200);
    const open = Object.fromEntries(listedWorkers(out.data).map((worker) => [worker.name, worker]));
    assert.equal(open["Exact Forty"].weeklyOvertime, 0);
    assert.ok(open["Exact Forty"].hoursSoFar > 0);
    assert.equal(overtimeBadgeLabel(open["Exact Forty"].weeklyOvertime), "");
    assert.equal(open["Quarter Over"].weeklyOvertime, 0.25);
    assert.equal(overtimeBadgeLabel(open["Quarter Over"].weeklyOvertime), "Overtime 0.25 h");
    assert.equal(open["Split Jobs"].weeklyOvertime, 4.5);
    assert.equal(overtimeBadgeLabel(open["Split Jobs"].weeklyOvertime), "Overtime 4.5 h");
    assert.equal(open["Submit Over"], undefined);

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "submit.over", pin: "246813" },
    });
    const crewToken = crewLogin.data.token;
    const hidden = await request(base, "/api/admin/assignments", { token: crewToken });
    assert.equal(hidden.response.status, 403);
    assert.equal(JSON.stringify(hidden.data).includes("weeklyOvertime"), false);

    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token: crewToken,
      body: { action: "in", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(clockIn.response.status, 200);
    const clockOut = await request(base, "/api/clock", {
      method: "POST",
      token: crewToken,
      body: { action: "out", location: { status: "no_location", reason: "GPS off" } },
    });
    assert.equal(clockOut.response.status, 200);
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewToken,
      body: { signature: "Alex Foreman" },
    });
    assert.equal(submitted.response.status, 201);
    assert.ok(submitted.data.total > 40);
    assert.ok(submitted.data.overtime > 0);
    const clockInAgain = await request(base, "/api/clock", {
      method: "POST",
      token: crewToken,
      body: { action: "in", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(clockInAgain.response.status, 200);

    const workerWeek = await request(base, "/api/week", { token: crewToken });
    assert.equal(workerWeek.response.status, 200);
    assert.equal(Object.hasOwn(workerWeek.data, "weeklyOvertime"), false);
    assert.equal(JSON.stringify(workerWeek.data).includes("Overtime "), false);

    const portalScript = await request(base, "/portal.js");
    assert.equal(portalScript.text.includes("ot-flag"), false);
    assert.equal(portalScript.text.includes("weeklyOvertime"), false);
    const crewScript = await request(base, "/app.js");
    assert.equal(crewScript.text.includes("ot-flag"), false);
    assert.equal(crewScript.text.includes("weeklyOvertime"), false);
  } finally {
    await harness.close();
  }
});
