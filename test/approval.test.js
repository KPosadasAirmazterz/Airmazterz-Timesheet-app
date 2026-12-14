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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-"));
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
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(id, employeeId, projectId, clockIn, clockOut, hours);
  return id;
}

test("company portal approves with the right PIN and flags a sheet back to the worker", async () => {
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
    const otherWorker = await createEmployee(db, { username: "crew.two", name: "Crew Two Hidden", pin: "135790" });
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
    const punchId = insertClosedPunch(db, {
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

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200);
    assert.equal(portal.data.username, "zz.demo");
    assert.equal(JSON.stringify(portal.data).includes("135790"), false);
    const otherPortal = await request(base, `/api/admin/companies/${otherCompany.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.other", pin: "246810", active: true },
    });
    assert.equal(otherPortal.response.status, 200);
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "ZZ Foreman", pin: "222333" },
    });
    assert.equal(foreman.response.status, 201);
    const activity = await request(base, "/api/admin/activity?limit=10", { token: adminToken });
    const loginChange = activity.data.entries.find((entry) => entry.action === "company.portal");
    assert.ok(loginChange);
    assert.equal(JSON.stringify(activity.data).includes("135790"), false);
    assert.equal(JSON.stringify(activity.data).includes("$2"), false);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const workerToken = workerLogin.data.token;
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerToken,
      body: { signature: "Crew One" },
    });
    assert.equal(submitted.response.status, 201);
    const otherLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.two", pin: "135790" },
    });
    const otherSubmitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: otherLogin.data.token,
      body: { signature: "Crew Two" },
    });
    assert.equal(otherSubmitted.response.status, 201);

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(companyLogin.response.status, 200);
    const companyToken = companyLogin.data.token;
    const otherCompanyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.other", pin: "246810" },
    });
    const otherCompanyToken = otherCompanyLogin.data.token;

    const queue = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.data.timesheets.length, 1);
    assert.equal(queue.data.timesheets[0].workerName, "Crew One");
    assert.equal(queue.data.timesheets[0].foreman, "ZZ Foreman");
    assert.equal(JSON.stringify(queue.data).includes("Crew Two Hidden"), false);
    assert.equal(JSON.stringify(queue.data).includes("ZZ Other"), false);

    const workerDenied = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: workerToken,
      body: { pin: "135790" },
    });
    assert.equal(workerDenied.response.status, 403);
    const adminDenied = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: adminToken,
      body: { pin: "correct-horse" },
    });
    assert.equal(adminDenied.response.status, 403);
    const otherDenied = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: otherCompanyToken,
      body: { pin: "246810" },
    });
    assert.equal(otherDenied.response.status, 403);
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at, null);

    const companyApprove = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: companyToken,
      body: { pin: "135790" },
    });
    assert.equal(companyApprove.response.status, 403);
    assert.equal(companyApprove.data.error, "Ask the office to add you as a foreman.");
    const companyFlag = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: companyToken,
      body: { pin: "135790", note: "Hours look short." },
    });
    assert.equal(companyFlag.response.status, 403);
    assert.equal(companyFlag.data.error, "Ask the office to add you as a foreman.");
    assert.ok(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id));
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at, null);
    const stillViewing = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(stillViewing.response.status, 200);
    assert.equal(stillViewing.data.timesheets.length, 1);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "ZZ Foreman", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200);
    const foremanToken = foremanLogin.data.token;

    const wrong = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "000000" },
    });
    assert.equal(wrong.response.status, 400);
    assert.equal(wrong.data.error, "PIN is wrong.");
    assert.equal(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at, null);

    const hoursBefore = db.prepare("SELECT hours FROM punches WHERE id = ?").get(punchId).hours;
    const editHours = await request(base, "/api/portal/punches", {
      method: "POST",
      token: companyToken,
      body: { punchId, hours: 1 },
    });
    assert.equal(editHours.response.status, 404);
    const editSheet = await request(base, `/api/portal/timesheets/${submitted.data.id}`, {
      method: "POST",
      token: companyToken,
      body: { hours: 1 },
    });
    assert.equal(editSheet.response.status, 404);
    const clock = await request(base, "/api/clock", {
      method: "POST",
      token: companyToken,
      body: { action: "out" },
    });
    assert.equal(clock.response.status, 401);
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = ?").get(punchId).hours, hoursBefore);

    const badFlag = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "000000", note: "Hours look short." },
    });
    assert.equal(badFlag.response.status, 400);
    assert.equal(badFlag.data.error, "PIN is wrong.");
    assert.ok(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id));

    const flagged = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333", note: "Hours look short." },
    });
    assert.equal(flagged.response.status, 200);
    assert.equal(flagged.data.note, "Hours look short.");
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id), undefined);
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = ?").get(punchId).hours, hoursBefore);
    const flaggedWeek = await request(base, "/api/week", { token: workerToken });
    assert.equal(flaggedWeek.data.submission, null);
    assert.equal(flaggedWeek.data.flag.note, "Hours look short.");
    assert.equal(flaggedWeek.data.flag.companyName, "ZZ Demo Co");
    const flaggedReview = await request(base, "/api/admin/week", { token: adminToken });
    const flaggedProject = flaggedReview.data.employees
      .find((person) => person.name === "Crew One")
      .projects.find((item) => item.projectName.includes("ZZ Demo Yard"));
    assert.equal(flaggedProject.approval.status, "flagged");
    assert.equal(flaggedProject.approval.note, "Hours look short.");

    const again = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerToken,
      body: { signature: "Crew One" },
    });
    assert.equal(again.response.status, 201);
    assert.equal(
      db.prepare("SELECT id FROM timesheet_flags WHERE employee_id = ? AND project_id = ?").get(worker.id, project.id),
      undefined,
    );
    const returned = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(returned.data.timesheets.length, 1);
    assert.equal(returned.data.timesheets[0].id, again.data.id);
    const waiting = await request(base, "/api/week", { token: workerToken });
    assert.ok(waiting.data.submission);
    assert.equal(waiting.data.submission.approvedAt, null);
    assert.equal(waiting.data.flag, null);

    const approved = await request(base, `/api/portal/timesheets/${again.data.id}/approve`, {
      method: "POST",
      token: foremanToken,
      body: { pin: "222333" },
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.companyName, "ZZ Demo Co");
    assert.equal(approved.data.foremanName, "ZZ Foreman");
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = ?").get(punchId).hours, hoursBefore);
    const row = db.prepare("SELECT * FROM timesheets WHERE id = ?").get(again.data.id);
    assert.ok(row.approved_at);
    assert.equal(row.approved_company_name, "ZZ Demo Co");
    assert.equal(row.approved_foreman_name, "ZZ Foreman");
    assert.throws(() => db.prepare("UPDATE timesheets SET notes = 'changed' WHERE id = ?").run(row.id), /locked/);
    assert.throws(() => db.prepare("DELETE FROM timesheets WHERE id = ?").run(row.id), /locked/);
    const duplicate = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerToken,
      body: { signature: "Crew One" },
    });
    assert.equal(duplicate.response.status, 409);
    const signed = await request(base, "/api/week", { token: workerToken });
    assert.equal(signed.data.submission.approvedBy, "ZZ Demo Co");
    const review = await request(base, "/api/admin/week", { token: adminToken });
    const seen = review.data.employees
      .find((person) => person.name === "Crew One")
      .projects.find((item) => item.projectName.includes("ZZ Demo Yard"));
    assert.equal(seen.approval.status, "approved");
    assert.equal(seen.approval.companyName, "ZZ Demo Co");
    const empty = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(empty.data.timesheets.length, 0);

    const turnedOff = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "", active: false },
    });
    assert.equal(turnedOff.response.status, 200);
    assert.equal(turnedOff.data.active, false);
    const closed = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(closed.response.status, 401);
    const afterOff = await request(base, "/api/portal/timesheets", { token: companyToken });
    assert.equal(afterOff.response.status, 401);

    const page = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.match(page, /Waiting for approval/);
    assert.match(page, /Your foreman flagged this week\. The office will review it; you'll need to sign again\./);
    const portalPage = fs.readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
    assert.match(portalPage, /Flag a problem/);
    assert.doesNotMatch(portalPage, /\/api\/clock|hours:/);
  } finally {
    await harness.close();
  }
});
