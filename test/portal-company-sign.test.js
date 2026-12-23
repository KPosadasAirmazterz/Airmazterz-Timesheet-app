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
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-company-sign-"));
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
  const admin = await createEmployee(db, {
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
  return { admin, token: login.data.token };
}

async function seedCompanyCrew(base, db, adminToken, adminId) {
  const workerA = await createEmployee(db, { username: "crew.a", name: "Crew A", pin: "246810" });
  const workerB = await createEmployee(db, { username: "crew.b", name: "Crew B", pin: "135791" });
  const projectA = createProject(db, { name: "Yard A" });
  const projectB = createProject(db, { name: "Yard B" });
  const company = createCompany(db, { name: "ZZ Demo Co", ownerId: adminId }, "test");
  assignProject(db, projectA.id, company.id, "test");
  assignProject(db, projectB.id, company.id, "test");
  db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
    projectA.id,
    "Luis Mora",
    workerA.id,
  );
  db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
    projectB.id,
    "Pat Lee",
    workerB.id,
  );
  const monday = weekStartMonday(weekEndingForInstant(new Date()));
  insertClosedPunch(db, {
    employeeId: workerA.id,
    projectId: projectA.id,
    clockIn: `${monday}T15:00:00.000Z`,
    clockOut: `${monday}T21:00:00.000Z`,
    hours: 6,
  });
  insertClosedPunch(db, {
    employeeId: workerB.id,
    projectId: projectB.id,
    clockIn: `${monday}T15:00:00.000Z`,
    clockOut: `${monday}T21:00:00.000Z`,
    hours: 4,
  });
  const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
    method: "POST",
    token: adminToken,
    body: { username: "zz.demo", pin: "135790", active: true },
  });
  assert.equal(portal.response.status, 200);
  for (const [name, pin] of [
    ["Luis Mora", "222333"],
    ["Pat Lee", "444555"],
  ]) {
    const added = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name, pin },
    });
    assert.equal(added.response.status, 201);
  }
  const loginA = await request(base, "/api/login", { method: "POST", body: { username: "crew.a", pin: "246810" } });
  const loginB = await request(base, "/api/login", { method: "POST", body: { username: "crew.b", pin: "135791" } });
  const sheetA = await request(base, "/api/timesheets", { method: "POST", token: loginA.data.token, body: {} });
  const sheetB = await request(base, "/api/timesheets", { method: "POST", token: loginB.data.token, body: {} });
  assert.equal(sheetA.response.status, 201);
  assert.equal(sheetB.response.status, 201);
  return { company, workerA, workerB, projectA, projectB, sheetA: sheetA.data, sheetB: sheetB.data };
}

test("the main company login can approve and flag with the company PIN", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, token: adminToken } = await office(base, db);
    const seeded = await seedCompanyCrew(base, db, adminToken, admin.id);

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(companyLogin.response.status, 200);
    assert.equal(companyLogin.data.foreman, null);
    const companyToken = companyLogin.data.token;

    const queue = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.data.foreman, null);
    assert.equal(queue.data.timesheets.length, 2);

    const wrongPin = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: companyToken,
      body: { pin: "000000" },
    });
    assert.equal(wrongPin.response.status, 400);
    assert.equal(wrongPin.data.error, "PIN is wrong.");
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(seeded.sheetA.id).approved_at, null);

    const foremanPin = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: companyToken,
      body: { pin: "222333" },
    });
    assert.equal(foremanPin.response.status, 400);
    assert.equal(foremanPin.data.error, "PIN is wrong.");

    const approved = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: companyToken,
      body: { pin: "135790", foremanName: "Fake Name" },
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.foremanName, "ZZ Demo Co");
    const approvedRow = db
      .prepare("SELECT approved_foreman_name, approved_company_name FROM timesheets WHERE id = ?")
      .get(seeded.sheetA.id);
    assert.equal(approvedRow.approved_foreman_name, "ZZ Demo Co");
    assert.equal(approvedRow.approved_company_name, "ZZ Demo Co");

    const flagged = await request(base, `/api/portal/timesheets/${seeded.sheetB.id}/flag`, {
      method: "POST",
      token: companyToken,
      body: { pin: "135790", note: "Hours look short." },
    });
    assert.equal(flagged.response.status, 200);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(seeded.sheetB.id), undefined);
    const mailbox = db
      .prepare("SELECT actor_name, foreman_name, note FROM mailbox_items WHERE kind = 'flag' AND note = ?")
      .get("Hours look short.");
    assert.equal(mailbox.actor_name, "ZZ Demo Co");
    assert.equal(mailbox.foreman_name, "ZZ Demo Co");
    const audit = db
      .prepare("SELECT actor, action FROM admin_audit WHERE action = 'mailbox.flag' ORDER BY created_at DESC")
      .get();
    assert.equal(audit.actor, "ZZ Demo Co");

    const after = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(after.data.timesheets.length, 0);

    const portalScript = fs.readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
    assert.match(portalScript, /Enter the company PIN/);
    assert.match(portalScript, /Enter your foreman PIN/);
    assert.equal(portalScript.includes("Ask the office to add you as a foreman."), false);
  } finally {
    await harness.close();
  }
});

test("a foreman still needs his own PIN and can act only on his crew", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, token: adminToken } = await office(base, db);
    const seeded = await seedCompanyCrew(base, db, adminToken, admin.id);
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200);
    const foremanToken = foremanLogin.data.token;

    const queue = await request(base, "/api/portal/timesheets", { token: foremanToken });
    assert.deepEqual(
      queue.data.timesheets.map((row) => row.workerName),
      ["Crew A"],
    );

    const companyPin = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "135790" },
    });
    assert.equal(companyPin.response.status, 400);
    assert.equal(companyPin.data.error, "PIN is wrong.");

    const otherCrew = await request(base, `/api/portal/timesheets/${seeded.sheetB.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333" },
    });
    assert.equal(otherCrew.response.status, 403);
    assert.equal(otherCrew.data.error, "That timesheet is not for your crew.");
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(seeded.sheetB.id).approved_at, null);

    const approved = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333" },
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.foremanName, "Luis Mora");
    assert.equal(
      db.prepare("SELECT approved_foreman_name FROM timesheets WHERE id = ?").get(seeded.sheetA.id).approved_foreman_name,
      "Luis Mora",
    );
  } finally {
    await harness.close();
  }
});

test("the first approve or flag wins and clears the sheet from both queues", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, token: adminToken } = await office(base, db);
    const seeded = await seedCompanyCrew(base, db, adminToken, admin.id);
    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    const companyToken = companyLogin.data.token;
    const foremanToken = foremanLogin.data.token;

    const companyFirst = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: companyToken,
      body: { pin: "135790" },
    });
    assert.equal(companyFirst.response.status, 200);
    const foremanLate = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333" },
    });
    assert.equal(foremanLate.response.status, 409);
    assert.equal(foremanLate.data.error, "This timesheet is already approved.");
    const flagLate = await request(base, `/api/portal/timesheets/${seeded.sheetA.id}/flag`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333", note: "Too late." },
    });
    assert.equal(flagLate.response.status, 409);

    const otherForeman = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Pat Lee", pin: "444555" },
    });
    assert.equal(otherForeman.response.status, 200);
    const flagged = await request(base, `/api/portal/timesheets/${seeded.sheetB.id}/flag`, {
      method: "POST",
      token: otherForeman.data.token,
      body: { pin: "444555", note: "Missing Friday." },
    });
    assert.equal(flagged.response.status, 200);
    const companyAfterFlag = await request(base, `/api/portal/timesheets/${seeded.sheetB.id}/approve`, {
      method: "POST",
      token: companyToken,
      body: { pin: "135790" },
    });
    assert.equal(companyAfterFlag.response.status, 404);

    const companyQueue = await request(base, "/api/portal/timesheets", { token: companyToken });
    const foremanQueue = await request(base, "/api/portal/timesheets", { token: foremanToken });
    assert.equal(companyQueue.data.timesheets.length, 0);
    assert.equal(foremanQueue.data.timesheets.length, 0);
    assert.equal(
      db.prepare("SELECT approved_foreman_name FROM timesheets WHERE id = ?").get(seeded.sheetA.id).approved_foreman_name,
      "ZZ Demo Co",
    );
    const mailbox = db
      .prepare("SELECT foreman_name FROM mailbox_items WHERE kind = 'flag' AND note = ?")
      .get("Missing Friday.");
    assert.equal(mailbox.foreman_name, "Pat Lee");
  } finally {
    await harness.close();
  }
});
