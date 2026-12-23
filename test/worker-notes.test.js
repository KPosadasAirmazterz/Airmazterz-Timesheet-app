import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { weekEndingForInstant } from "../server/time.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { activitySummary } from "../public/activity-text.js";

const LEGACY_NOTE = "Gate was locked Monday.";
const FIRST_NOTE = "Called out Monday (FAKE).";
const EDITED_NOTE = "Called out Monday, back Tuesday (FAKE).";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-notes-"));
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

async function login(base, username, pin) {
  const result = await request(base, "/api/login", {
    method: "POST",
    body: { username, pin },
  });
  assert.equal(result.response.status, 200, result.text);
  return result;
}

function insertClosedPunch(db, { employeeId, projectId }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, 8, 'captured', 32.7, -96.8, 15, ?, 'captured', 32.71, -96.81, 20, ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    "2026-11-23T14:00:00.000Z",
    "2026-11-23T22:00:00.000Z",
    "2026-11-23T14:00:00.000Z",
    "2026-11-23T22:00:00.000Z",
  );
}

function timesheetBody(projectId, notes) {
  const body = {
    weekEnding: "2026-11-29",
    projectId,
    foreman: "Alex Foreman",
    signature: "Alex Foreman",
  };
  if (notes !== undefined) body.notes = notes;
  return body;
}

test("crew APIs neither return nor accept notes, and an admin can read and write one note per worker", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    await createEmployee(db, { username: "crew.two", name: "Crew Two", pin: "135790" });
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const project = createProject(db, { name: "Test Yard" });
    insertClosedPunch(db, { employeeId: worker.id, projectId: project.id });

    const crewLogin = await login(base, "crew.one", "246810");
    const crewToken = crewLogin.data.token;
    assert.equal(crewLogin.data.employee.note, undefined);
    assert.equal(crewLogin.data.employee.notes, undefined);
    assert.equal(crewLogin.text.includes(FIRST_NOTE), false);

    const blank = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewToken,
      body: timesheetBody(project.id, "   "),
    });
    assert.equal(blank.response.status, 400);
    assert.equal(blank.data.error, "Notes are not accepted.");

    const rejected = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewToken,
      body: timesheetBody(project.id, LEGACY_NOTE),
    });
    assert.equal(rejected.response.status, 400);
    assert.equal(rejected.data.error, "Notes are not accepted.");
    assert.equal(rejected.text.includes(LEGACY_NOTE), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timesheets").get().n, 0);

    const notText = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewToken,
      body: timesheetBody(project.id, 12),
    });
    assert.equal(notText.response.status, 400);
    assert.equal(notText.data.error, "Notes are not accepted.");

    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Alex Foreman",
      worker.id,
    );
    const emptyWeek = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewToken,
      body: {
        weekEnding: "2026-01-04",
        projectId: project.id,
        foreman: "Alex Foreman",
        signature: "Alex Foreman",
        notes: "",
      },
    });
    assert.equal(emptyWeek.response.status, 400);
    assert.match(emptyWeek.data.error, /no hours/);

    const weekEnding = weekEndingForInstant(new Date());
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours,
         in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 8, 'captured', 'captured')`,
    ).run(
      crypto.randomUUID(),
      worker.id,
      project.id,
      new Date().toISOString(),
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    );

    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewToken,
      body: timesheetBody(project.id),
    });
    assert.equal(submitted.response.status, 201);
    assert.equal(submitted.data.notes, undefined);
    assert.equal(submitted.data.note, undefined);
    assert.equal(submitted.text.includes(LEGACY_NOTE), false);
    const sheet = db.prepare("SELECT notes FROM timesheets WHERE id = ?").get(submitted.data.id);
    assert.equal(sheet.notes, "");

    db.prepare("UPDATE timesheets SET notes = ? WHERE id = ?").run(LEGACY_NOTE, submitted.data.id);
    const week = await request(base, `/api/week?weekEnding=${weekEnding}&projectId=${project.id}`, {
      token: crewToken,
    });
    assert.equal(week.response.status, 200);
    assert.equal(week.data.notes, undefined);
    assert.equal(week.data.submission.notes, undefined);
    assert.equal(week.text.includes(LEGACY_NOTE), false);
    assert.equal(db.prepare("SELECT notes FROM timesheets WHERE id = ?").get(submitted.data.id).notes, LEGACY_NOTE);

    const clocked = await request(base, "/api/clock", {
      method: "POST",
      token: crewToken,
      body: {
        action: "in",
        projectId: project.id,
        notes: "Crew clock note",
        location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() },
      },
    });
    assert.equal(clocked.response.status, 200);
    assert.equal(clocked.text.includes("Crew clock note"), false);
    assert.equal(clocked.data.notes, undefined);
    assert.equal(clocked.data.week.notes, undefined);

    const me = await request(base, "/api/me", { token: crewToken });
    assert.equal(me.response.status, 200);
    assert.equal(me.data.note, undefined);
    assert.equal(me.data.notes, undefined);

    const anon = await request(base, "/api/admin/workers");
    assert.equal(anon.response.status, 401);
    assert.equal(anon.data.error, "Login required.");
    const anonWrite = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      body: { note: FIRST_NOTE },
    });
    assert.equal(anonWrite.response.status, 401);

    const crewRead = await request(base, "/api/admin/workers", { token: crewToken });
    assert.equal(crewRead.response.status, 403);
    assert.equal(crewRead.data.error, "Administrator login required.");
    assert.equal(crewRead.text.includes(FIRST_NOTE), false);
    const crewWrite = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: crewToken,
      body: { note: FIRST_NOTE },
    });
    assert.equal(crewWrite.response.status, 403);
    assert.equal(crewWrite.text.includes(FIRST_NOTE), false);
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = ?").get(worker.id).note, "");

    const adminLogin = await login(base, "office.admin", "correct-horse");
    const adminToken = adminLogin.data.token;
    const listed = await request(base, "/api/admin/workers", { token: adminToken });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.workers.length, 2);
    assert.equal(listed.data.workers.some((person) => person.username === "office.admin"), false);
    assert.equal(listed.text.includes("password"), false);
    const listedWorker = listed.data.workers.find((person) => person.id === worker.id);
    assert.equal(listedWorker.name, "Crew One");
    assert.equal(listedWorker.note, "");

    const created = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: `  ${FIRST_NOTE}  ` },
    });
    assert.equal(created.response.status, 200);
    assert.equal(created.data.note, FIRST_NOTE);
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = ?").get(worker.id).note, FIRST_NOTE);

    const edited = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: `Line one\r\n${EDITED_NOTE}` },
    });
    assert.equal(edited.response.status, 200);
    assert.equal(edited.data.note, `Line one\n${EDITED_NOTE}`);

    const again = await request(base, "/api/admin/workers", { token: adminToken });
    assert.equal(again.data.workers.find((person) => person.id === worker.id).note, `Line one\n${EDITED_NOTE}`);
    const untouched = again.data.workers.find((person) => person.username === "crew.two");
    assert.equal(untouched.note, "");

    const same = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: `Line one\n${EDITED_NOTE}` },
    });
    assert.equal(same.response.status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'employee.note'").get().n, 2);

    const crewAfter = await request(base, "/api/me", { token: crewToken });
    assert.equal(crewAfter.text.includes(EDITED_NOTE), false);
    assert.equal(crewAfter.data.note, undefined);
    const weekAfter = await request(base, `/api/week?weekEnding=2026-11-29&projectId=${project.id}`, {
      token: crewToken,
    });
    assert.equal(weekAfter.text.includes(EDITED_NOTE), false);
    assert.equal(weekAfter.text.includes(LEGACY_NOTE), false);
    const crewReadAfter = await request(base, "/api/admin/workers", { token: crewToken });
    assert.equal(crewReadAfter.response.status, 403);
    assert.equal(crewReadAfter.text.includes(EDITED_NOTE), false);
    const crewWriteAfter = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: crewToken,
      body: { note: "Crew overwrite" },
    });
    assert.equal(crewWriteAfter.response.status, 403);
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = ?").get(worker.id).note, `Line one\n${EDITED_NOTE}`);
    assert.equal(db.prepare("SELECT notes FROM timesheets WHERE id = ?").get(submitted.data.id).notes, LEGACY_NOTE);

    const onAdmin = await request(base, `/api/admin/workers/${admin.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: "Not a worker" },
    });
    assert.equal(onAdmin.response.status, 400);
    assert.equal(onAdmin.data.error, "Worker not found.");

    const tooLong = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: "n".repeat(2001) },
    });
    assert.equal(tooLong.response.status, 400);
    assert.match(tooLong.data.error, /2000/);
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = ?").get(worker.id).note, `Line one\n${EDITED_NOTE}`);

    const badType = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: 12 },
    });
    assert.equal(badType.response.status, 400);
    assert.equal(badType.data.error, "Notes must be text.");

    const extra = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: "Nope", role: "admin" },
    });
    assert.equal(extra.response.status, 400);
    assert.match(extra.data.error, /Unknown field/);

    const cleared = await request(base, `/api/admin/workers/${worker.id}/note`, {
      method: "POST",
      token: adminToken,
      body: { note: "   " },
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(cleared.data.note, "");
    assert.equal(db.prepare("SELECT note FROM employees WHERE id = ?").get(worker.id).note, "");

    const audit = db.prepare("SELECT before_json, after_json FROM admin_audit WHERE action = 'employee.note' ORDER BY id DESC LIMIT 1").get();
    const summary = activitySummary({
      action: "employee.note",
      before: JSON.parse(audit.before_json),
      after: JSON.parse(audit.after_json),
    });
    assert.equal(summary.label, "Edited worker note");
    assert.match(summary.title, /Crew One/);

    const crewPage = await request(base, "/");
    assert.equal(crewPage.response.status, 200);
    assert.doesNotMatch(crewPage.text, /id="notes"/);
    assert.doesNotMatch(crewPage.text, /notes-heading/);
    assert.doesNotMatch(crewPage.text, /Optional notes/);
    const adminPage = await request(base, "/admin");
    assert.doesNotMatch(adminPage.text, /id="tab-notes"/);
    assert.doesNotMatch(adminPage.text, /id="panel-notes"/);
    assert.match(adminPage.text, /id="tab-roster"/);
    const adminScript = await request(base, "/dashboard.js");
    assert.match(adminScript.text, /worker-office-note/);
    assert.match(adminScript.text, /Office note/);
    assert.match(adminScript.text, /\/api\/admin\/workers\/\$\{state\.workerId\}\/note/);
  } finally {
    await harness.close();
  }
});
