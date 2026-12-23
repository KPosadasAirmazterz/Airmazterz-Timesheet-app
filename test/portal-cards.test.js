import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { setLang, t } from "../public/i18n.js";
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

const TOTALS_LINE = "Total {total} h · Regular {regular} · Overtime {overtime}";
const FLAG_LINE = 'Flagged before on {date} by {foreman}: "{note}"';

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-cards-"));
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
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function insertClosedPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours);
}

async function office(base, db) {
  await createEmployee(db, {
    username: "office.admin",
    name: "Office Admin",
    pin: "correct-horse",
    role: "admin",
  });
  const login = await request(base, "/api/login", {
    method: "POST",
    body: { username: "office.admin", pin: "correct-horse" },
  });
  assert.equal(login.response.status, 200);
  return login.data.token;
}

test("the portal keeps Change PIN behind the header and returns to the queue after a save", () => {
  const portalPage = fs.readFileSync(new URL("../public/portal.html", import.meta.url), "utf8");
  const portalScript = fs.readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
  assert.match(portalPage, /id="change-pin"/);
  assert.match(portalPage, /id="change-pin-card"[^>]*hidden/);
  assert.match(portalPage, /id="change-pin-cancel"/);
  assert.match(portalPage, /id="pin-changed-banner"/);
  assert.match(portalPage, /id="queue"/);
  assert.match(portalPage, /id="queue-empty"/);
  assert.doesNotMatch(portalPage, /id="show-change-pin"/);
  assert.match(portalScript, /function openChangePin\(/);
  assert.match(portalScript, /function closeChangePin\(/);
  assert.match(portalScript, /state\.pinChanged = true/);
  assert.match(portalScript, /PIN changed\./);
  assert.match(portalScript, /event\.key !== "Escape"/);
});

test("portal cards render the server weekly split and the prior-flag sentence", () => {
  const portalScript = fs.readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
  assert.match(portalScript, /Enter the company PIN/);
  assert.match(portalScript, /Enter your foreman PIN/);
  assert.match(portalScript, /weekTotals\(sheet\)/);
  assert.match(portalScript, /sheet\.priorFlags/);
  assert.match(portalScript, /Total \{total\} h · Regular \{regular\} · Overtime \{overtime\}/);
  assert.match(portalScript, /sheet\.total/);
  assert.match(portalScript, /sheet\.regular/);
  assert.match(portalScript, /sheet\.overtime/);
  assert.match(portalScript, /Flagged before on \{date\} by \{foreman\}/);
  setLang("es");
  try {
    assert.equal(
      t(TOTALS_LINE, { total: "46.5", regular: "40", overtime: "6.5" }),
      "Total 46.5 h · Regular 40 · Tiempo extra 6.5",
    );
    assert.equal(
      t(FLAG_LINE, { date: "Dec 15, 2026", foreman: "Test Foreman", note: "Hours look high." }),
      'Marcado antes el Dec 15, 2026 por Test Foreman: "Hours look high."',
    );
  } finally {
    setLang("en");
  }
});

test("portal payload reuses stored regular, overtime, and total for company and foreman", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const adminToken = await office(base, db);
    const worker = await createEmployee(db, { username: "crew.one", name: "Test Worker One", pin: "246810" });
    const otherWorker = await createEmployee(db, { username: "crew.two", name: "Test Worker Two", pin: "135791" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const otherProject = createProject(db, { name: "ZZ Other Yard" });
    const admin = db.prepare("SELECT id FROM employees WHERE username = 'office.admin'").get();
    const company = createCompany(db, { name: "ZZ Demo Mechanical", ownerId: admin.id }, "test");
    const otherCompany = createCompany(db, { name: "ZZ Other Mechanical", ownerId: admin.id }, "test");
    assignProject(db, project.id, company.id, "test");
    assignProject(db, otherProject.id, otherCompany.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Test Foreman",
      worker.id,
    );
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      otherProject.id,
      "Other Foreman",
      otherWorker.id,
    );
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 46.5,
    });
    insertClosedPunch(db, {
      employeeId: otherWorker.id,
      projectId: otherProject.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 8,
    });

    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200);
    const otherPortal = await request(base, `/api/admin/companies/${otherCompany.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.other", pin: "246810", active: true },
    });
    assert.equal(otherPortal.response.status, 200);
    const added = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Test Foreman", pin: "222333" },
    });
    assert.equal(added.response.status, 201);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: {},
    });
    assert.equal(submitted.response.status, 201);
    assert.equal(submitted.data.regular, 40);
    assert.equal(submitted.data.overtime, 6.5);
    assert.equal(submitted.data.total, 46.5);

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(companyLogin.response.status, 200);
    assert.equal(companyLogin.data.foreman, null);
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Test Foreman", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200);

    for (const token of [companyLogin.data.token, foremanLogin.data.token]) {
      const queue = await request(base, "/api/portal/timesheets", { token });
      assert.equal(queue.response.status, 200);
      assert.equal(queue.data.timesheets.length, 1);
      const sheet = queue.data.timesheets[0];
      assert.equal(sheet.workerName, "Test Worker One");
      assert.equal(sheet.regular, 40);
      assert.equal(sheet.overtime, 6.5);
      assert.equal(sheet.total, 46.5);
      assert.deepEqual(sheet.priorFlags, []);
    }
  } finally {
    await harness.close();
  }
});

test("a resubmitted sheet shows every prior flag, newest first, and only to that company", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const adminToken = await office(base, db);
    const worker = await createEmployee(db, { username: "crew.one", name: "Test Worker One", pin: "246810" });
    const quiet = await createEmployee(db, { username: "crew.quiet", name: "Test Worker Two", pin: "135791" });
    const otherWorker = await createEmployee(db, { username: "crew.other", name: "Other Worker", pin: "135792" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const otherProject = createProject(db, { name: "ZZ Other Yard" });
    const admin = db.prepare("SELECT id FROM employees WHERE username = 'office.admin'").get();
    const company = createCompany(db, { name: "ZZ Demo Mechanical", ownerId: admin.id }, "test");
    const otherCompany = createCompany(db, { name: "ZZ Other Mechanical", ownerId: admin.id }, "test");
    assignProject(db, project.id, company.id, "test");
    assignProject(db, otherProject.id, otherCompany.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Test Foreman",
      worker.id,
    );
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Test Foreman",
      quiet.id,
    );
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      otherProject.id,
      "Other Foreman",
      otherWorker.id,
    );
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    for (const person of [worker, quiet]) {
      insertClosedPunch(db, {
        employeeId: person.id,
        projectId: project.id,
        clockIn: `${monday}T15:00:00.000Z`,
        clockOut: `${monday}T23:00:00.000Z`,
        hours: 8,
      });
    }
    insertClosedPunch(db, {
      employeeId: otherWorker.id,
      projectId: otherProject.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 8,
    });

    for (const username of ["crew.one", "crew.quiet", "crew.other"]) {
      const pin = username === "crew.one" ? "246810" : username === "crew.quiet" ? "135791" : "135792";
      const login = await request(base, "/api/login", { method: "POST", body: { username, pin } });
      const submitted = await request(base, "/api/timesheets", {
        method: "POST",
        token: login.data.token,
        body: {},
      });
      assert.equal(submitted.response.status, 201, username);
    }

    assert.equal(
      (
        await request(base, `/api/admin/companies/${company.id}/portal`, {
          method: "POST",
          token: adminToken,
          body: { username: "zz.demo", pin: "135790", active: true },
        })
      ).response.status,
      200,
    );
    assert.equal(
      (
        await request(base, `/api/admin/companies/${otherCompany.id}/portal`, {
          method: "POST",
          token: adminToken,
          body: { username: "zz.other", pin: "246810", active: true },
        })
      ).response.status,
      200,
    );
    assert.equal(
      (
        await request(base, `/api/admin/companies/${company.id}/foremen`, {
          method: "POST",
          token: adminToken,
          body: { name: "Test Foreman", pin: "222333" },
        })
      ).response.status,
      201,
    );
    assert.equal(
      (
        await request(base, `/api/admin/companies/${otherCompany.id}/foremen`, {
          method: "POST",
          token: adminToken,
          body: { name: "Other Foreman", pin: "444555" },
        })
      ).response.status,
      201,
    );

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Test Foreman", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200);
    const foremanToken = foremanLogin.data.token;
    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const otherLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.other", foreman: "Other Foreman", pin: "444555" },
    });
    assert.equal(otherLogin.response.status, 200);

    const firstQueue = await request(base, "/api/portal/timesheets", { token: foremanToken });
    const firstSheet = firstQueue.data.timesheets.find((sheet) => sheet.workerName === "Test Worker One");
    const quietSheet = firstQueue.data.timesheets.find((sheet) => sheet.workerName === "Test Worker Two");
    assert.ok(firstSheet);
    assert.deepEqual(quietSheet.priorFlags, []);

    const firstFlag = await request(base, `/api/portal/timesheets/${firstSheet.id}/flag`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333", note: "Hours look high." },
    });
    assert.equal(firstFlag.response.status, 200);
    const stored = db
      .prepare("SELECT actor_name, foreman_name, note FROM mailbox_items WHERE kind = 'flag' AND note = ?")
      .get("Hours look high.");
    assert.equal(stored.actor_name, "ZZ Demo Mechanical");
    assert.equal(stored.foreman_name, "Test Foreman");

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const resubmitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: {},
    });
    assert.equal(resubmitted.response.status, 201);
    assert.equal(
      db.prepare("SELECT id FROM timesheet_flags WHERE employee_id = ? AND project_id = ?").get(worker.id, project.id),
      undefined,
    );

    const afterFirst = await request(base, "/api/portal/timesheets", { token: companyLogin.data.token });
    const marked = afterFirst.data.timesheets.find((sheet) => sheet.workerName === "Test Worker One");
    assert.equal(marked.priorFlags.length, 1);
    assert.equal(marked.priorFlags[0].note, "Hours look high.");
    assert.equal(marked.priorFlags[0].foremanName, "Test Foreman");
    assert.ok(marked.priorFlags[0].flaggedAt);
    const stillQuiet = afterFirst.data.timesheets.find((sheet) => sheet.workerName === "Test Worker Two");
    assert.deepEqual(stillQuiet.priorFlags, []);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const secondFlag = await request(base, `/api/portal/timesheets/${marked.id}/flag`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333", note: "Still short on Friday." },
    });
    assert.equal(secondFlag.response.status, 200);
    const resubmittedAgain = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: {},
    });
    assert.equal(resubmittedAgain.response.status, 201);

    const foremanQueue = await request(base, "/api/portal/timesheets", { token: foremanToken });
    const twice = foremanQueue.data.timesheets.find((sheet) => sheet.workerName === "Test Worker One");
    assert.deepEqual(
      twice.priorFlags.map((flag) => flag.note),
      ["Still short on Friday.", "Hours look high."],
    );
    assert.ok(twice.priorFlags[0].flaggedAt >= twice.priorFlags[1].flaggedAt);
    assert.equal(twice.priorFlags[0].foremanName, "Test Foreman");
    assert.equal(twice.priorFlags[1].foremanName, "Test Foreman");

    const otherQueue = await request(base, "/api/portal/timesheets", { token: otherLogin.data.token });
    const otherText = JSON.stringify(otherQueue.data);
    assert.equal(otherText.includes("Hours look high."), false);
    assert.equal(otherText.includes("Still short on Friday."), false);
    assert.equal(otherText.includes("Test Worker One"), false);
    assert.equal(otherQueue.data.timesheets.length, 1);
    assert.equal(otherQueue.data.timesheets[0].workerName, "Other Worker");
    assert.deepEqual(otherQueue.data.timesheets[0].priorFlags, []);

    db.prepare(
      `INSERT INTO mailbox_items (
         id, kind, status, employee_id, project_id, week_ending, actor_name, note, created_at, foreman_name
       ) VALUES (?, 'hours', 'open', ?, ?, ?, 'ZZ Demo Mechanical', ?, ?, NULL)`,
    ).run(
      crypto.randomUUID(),
      quiet.id,
      project.id,
      quietSheet.weekEnding,
      "Office changed a punch.",
      new Date().toISOString(),
    );
    const hoursOnly = await request(base, "/api/portal/timesheets", { token: companyLogin.data.token });
    const quietAfter = hoursOnly.data.timesheets.find((sheet) => sheet.workerName === "Test Worker Two");
    assert.deepEqual(quietAfter.priorFlags, []);
    assert.equal(JSON.stringify(hoursOnly.data).includes("Office changed a punch."), false);
  } finally {
    await harness.close();
  }
});
