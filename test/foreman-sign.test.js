import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { todayChicago, weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-foreman-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, options);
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

async function request(base, urlPath, { method = "GET", token, body, ip } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ip) headers["X-Forwarded-For"] = ip;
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

test("a foreman can approve only his own company's weeks, and the stamp comes from his login", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, token: adminToken } = await office(base, db);
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const otherWorker = await createEmployee(db, { username: "crew.two", name: "Crew Two", pin: "135791" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const otherProject = createProject(db, { name: "ZZ Other Yard" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id }, "test");
    const otherCompany = createCompany(db, { name: "ZZ Other Co", ownerId: admin.id }, "test");
    assignProject(db, project.id, company.id, "test");
    assignProject(db, otherProject.id, otherCompany.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "ZZ Foreman",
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
      hours: 6,
    });
    insertClosedPunch(db, {
      employeeId: otherWorker.id,
      projectId: otherProject.id,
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
    const otherPortal = await request(base, `/api/admin/companies/${otherCompany.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.other", pin: "246810", active: true },
    });
    assert.equal(otherPortal.response.status, 200);

    const added = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Luis Mora", pin: "222333" },
    });
    assert.equal(added.response.status, 201);
    assert.equal(added.data.name, "Luis Mora");
    assert.equal(JSON.stringify(added.data).includes("222333"), false);
    assert.equal(JSON.stringify(added.data).includes("$2"), false);
    const pinHash = db.prepare("SELECT pin_hash FROM company_foremen WHERE id = ?").get(added.data.id).pin_hash;
    assert.match(pinHash, /^\$2[ab]\$12\$/);
    assert.equal(await bcrypt.compare("222333", pinHash), true);

    const duplicate = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "luis mora", pin: "333444" },
    });
    assert.equal(duplicate.response.status, 400);

    const otherForeman = await request(base, `/api/admin/companies/${otherCompany.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Pat Lee", pin: "444555" },
    });
    assert.equal(otherForeman.response.status, 201);
    const activity = await request(base, "/api/admin/activity?limit=20", { token: adminToken });
    assert.equal(JSON.stringify(activity.data).includes("222333"), false);
    assert.equal(JSON.stringify(activity.data).includes("$2"), false);
    assert.ok(activity.data.entries.some((entry) => entry.action === "company.foreman_add" && entry.after.name === "Luis Mora"));

    const companies = await request(base, "/api/admin/companies?scope=all", { token: adminToken });
    const listed = companies.data.companies.find((row) => row.id === company.id);
    assert.deepEqual(listed.foremen, [{ id: added.data.id, name: "Luis Mora" }]);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { notes: "Gate was locked." },
    });
    assert.equal(submitted.response.status, 201);
    const otherLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.two", pin: "135791" },
    });
    const otherSubmitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: otherLogin.data.token,
      body: {},
    });
    assert.equal(otherSubmitted.response.status, 201);

    const asCompanyPin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "222333" },
    });
    assert.equal(asCompanyPin.response.status, 401);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200);
    assert.equal(foremanLogin.data.foreman.name, "Luis Mora");
    assert.equal(foremanLogin.data.company.name, "ZZ Demo Co");
    const foremanToken = foremanLogin.data.token;

    const otherLoginPortal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.other", foreman: "Pat Lee", pin: "444555" },
    });
    assert.equal(otherLoginPortal.response.status, 200);
    const otherToken = otherLoginPortal.data.token;

    const queue = await request(base, "/api/portal/timesheets", { token: foremanToken });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.data.foreman.name, "Luis Mora");
    assert.equal(queue.data.timesheets.length, 1);
    assert.equal(queue.data.timesheets[0].id, submitted.data.id);
    assert.equal(JSON.stringify(queue.data).includes("Crew Two"), false);

    const crossed = await request(base, `/api/portal/timesheets/${otherSubmitted.data.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333", foremanName: "Luis Mora", approvedAt: "2001-01-01T00:00:00.000Z" },
    });
    assert.equal(crossed.response.status, 403);
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(otherSubmitted.data.id).approved_at, null);

    const otherTriesOurs = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: otherToken,
      body: { pin: "444555" },
    });
    assert.equal(otherTriesOurs.response.status, 403);
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at, null);

    const bareFlag = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333" },
    });
    assert.equal(bareFlag.response.status, 400);
    assert.ok(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id));

    const before = Date.now();
    const approved = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: {
        pin: "222333",
        foremanName: "Fake Name",
        approvedAt: "2001-01-01T00:00:00.000Z",
        signatureDate: "2001-01-01",
      },
    });
    const after = Date.now();
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.foremanName, "Luis Mora");
    assert.notEqual(approved.data.approvedAt, "2001-01-01T00:00:00.000Z");
    const approvedAt = Date.parse(approved.data.approvedAt);
    assert.ok(approvedAt >= before - 2000 && approvedAt <= after + 2000);
    const row = db.prepare("SELECT approved_foreman_name, approved_at FROM timesheets WHERE id = ?").get(submitted.data.id);
    assert.equal(row.approved_foreman_name, "Luis Mora");
    assert.equal(row.approved_at, approved.data.approvedAt);
    assert.notEqual(row.approved_foreman_name, "ZZ Foreman");
    assert.notEqual(row.approved_foreman_name, "Fake Name");

    const removed = await request(base, `/api/admin/companies/${company.id}/foremen/${added.data.id}/remove`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(removed.response.status, 200);
    const signedOut = await request(base, "/api/portal/timesheets", { token: foremanToken });
    assert.equal(signedOut.response.status, 401);
    const gone = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(gone.response.status, 401);
  } finally {
    await harness.close();
  }
});

test("a worker cannot set the signature date or a typed foreman name", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin } = await office(base, db);
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id }, "test");
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Luis Mora",
      worker.id,
    );
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 6,
    });
    const login = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: login.data.token,
      body: {
        signature: "Typed Name",
        signatureDate: "2020-01-05",
        notes: "Left early Friday.",
      },
    });
    assert.equal(submitted.response.status, 201);
    const today = todayChicago(new Date());
    assert.equal(submitted.data.signature, "");
    assert.equal(submitted.data.signatureDate, today);
    assert.notEqual(submitted.data.signatureDate, "2020-01-05");
    assert.notEqual(submitted.data.signature, "Typed Name");
    const row = db
      .prepare("SELECT signature, signature_date, date_submitted, foreman, notes FROM timesheets WHERE id = ?")
      .get(submitted.data.id);
    assert.equal(row.signature, "");
    assert.equal(row.signature_date, today);
    assert.equal(row.date_submitted, today);
    assert.equal(row.foreman, "Luis Mora");
    assert.equal(row.notes, "Left early Friday.");

    const page = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    assert.equal(page.includes('id="signature"'), false);
    assert.equal(page.includes('id="signature-date"'), false);
    assert.equal(page.includes("signatureDate"), false);
    const script = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.equal(script.includes("signatureDate"), false);
    assert.equal(script.includes("Typed signature"), false);
  } finally {
    await harness.close();
  }
});

test("an old company PIN can still sign in and view, and cannot approve or flag", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { admin, token: adminToken } = await office(base, db);
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id }, "test");
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "ZZ Foreman",
      worker.id,
    );
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 6,
    });
    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200);
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Luis Mora", pin: "222333" },
    });
    assert.equal(foreman.response.status, 201);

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

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(companyLogin.response.status, 200);
    assert.equal(companyLogin.data.foreman, null);
    assert.equal(companyLogin.data.company.name, "ZZ Demo Co");

    const foremanPinAsCompany = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "222333" },
    });
    assert.equal(foremanPinAsCompany.response.status, 401);
    const companyPinAsForeman = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "135790" },
    });
    assert.equal(companyPinAsForeman.response.status, 401);

    const queue = await request(base, "/api/portal/timesheets", { token: companyLogin.data.token });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.data.foreman, null);
    assert.equal(queue.data.timesheets.length, 1);

    const approved = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: companyLogin.data.token,
      body: { pin: "135790", foremanName: "Someone Else", approvedAt: "2001-01-01T00:00:00.000Z" },
    });
    assert.equal(approved.response.status, 403);
    assert.equal(approved.data.error, "Ask the office to add you as a foreman.");
    const flagged = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: companyLogin.data.token,
      body: { pin: "135790", note: "Hours look short." },
    });
    assert.equal(flagged.response.status, 403);
    assert.equal(flagged.data.error, "Ask the office to add you as a foreman.");
    const row = db.prepare("SELECT approved_at, approved_foreman_name FROM timesheets WHERE id = ?").get(submitted.data.id);
    assert.equal(row.approved_at, null);
    assert.equal(row.approved_foreman_name, null);
    const stillThere = await request(base, "/api/portal/timesheets", { token: companyLogin.data.token });
    assert.equal(stillThere.response.status, 200);
    assert.equal(stillThere.data.timesheets.length, 1);
    assert.equal(stillThere.data.timesheets[0].id, submitted.data.id);
    const portalScript = fs.readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
    assert.match(portalScript, /Ask the office to add you as a foreman\./);
  } finally {
    await harness.close();
  }
});

test("five wrong foreman PINs use the portal lockout and do not lock the crew or the company username", async () => {
  const harness = await start({ trustProxy: true });
  const { db, base } = harness;
  try {
    const { admin, token: adminToken } = await office(base, db);
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id }, "test");
    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200);
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Luis Mora", pin: "222333" },
    });
    assert.equal(foreman.response.status, 201);

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const wrong = await request(base, "/api/portal/login", {
        method: "POST",
        ip: "203.0.113.10",
        body: { username: "zz.demo", foreman: "Luis Mora", pin: "000000" },
      });
      assert.equal(wrong.response.status, attempt === 5 ? 429 : 401);
    }
    const locked = await request(base, "/api/portal/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(locked.response.status, 429);

    const keys = db.prepare("SELECT subject_type || ':' || subject_key AS key FROM lockouts").all().map((row) => row.key);
    assert.ok(keys.includes("account:portal:foreman:zz.demo:luis mora"));
    assert.equal(keys.includes("account:portal:zz.demo"), false);
    assert.equal(keys.includes("account:crew.one"), false);

    const companyStill = await request(base, "/api/portal/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(companyStill.response.status, 200);
    assert.equal(companyStill.data.foreman, null);

    const crew = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.10",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(crew.response.status, 200);
  } finally {
    await harness.close();
  }
});
