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
import { projectLabel } from "../server/labels.js";
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-follow-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return {
    db,
    base: `http://127.0.0.1:${server.address().port}`,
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

function punch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(id, employeeId, projectId, clockIn, clockOut, hours);
  return id;
}

test("project label is the company name and site address", () => {
  assert.equal(
    projectLabel({
      name: "North Lot",
      companyName: "ZZ Demo Co",
      companyAddress: "100 Fake St",
      companyCity: "Dallas",
    }),
    "ZZ Demo Co, 100 Fake St, Dallas — North Lot",
  );
  assert.equal(
    projectLabel({
      name: "North Lot",
      companyName: "ZZ Demo Co",
      companyAddress: "100 Fake St",
      companyCity: "",
    }),
    "ZZ Demo Co, 100 Fake St — North Lot",
  );
  assert.equal(projectLabel({ name: "North Lot" }), "North Lot");
});

test("in-house approval, hour correction, and re-sign stay off the company portal", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const crew = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const house = await createEmployee(db, { username: "house.one", name: "House Foreman", pin: "135790" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id, address: "100 Fake St", city: "Dallas" }, "test");
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(project.id, "ZZ Foreman", crew.id);
    db.prepare(
      "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, in_house_foreman = 1 WHERE id = ?",
    ).run(project.id, "House Foreman", house.id);
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    const crewPunch = punch(db, {
      employeeId: crew.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 6,
    });
    punch(db, {
      employeeId: house.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T20:00:00.000Z`,
      hours: 5,
    });

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const crewLogin = await request(base, "/api/login", { method: "POST", body: { username: "crew.one", pin: "246810" } });
    const week = await request(base, "/api/week", { token: crewLogin.data.token });
    assert.equal(week.data.projectName, "ZZ Demo Co, 100 Fake St, Dallas — ZZ Demo Yard");

    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.company", pin: "135791", active: true },
    });
    const crewSheet = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewLogin.data.token,
      body: { signature: "Crew One" },
    });
    assert.equal(crewSheet.response.status, 201);
    const houseLogin = await request(base, "/api/login", { method: "POST", body: { username: "house.one", pin: "135790" } });
    const houseSheet = await request(base, "/api/timesheets", {
      method: "POST",
      token: houseLogin.data.token,
      body: { signature: "House Foreman" },
    });
    assert.equal(houseSheet.response.status, 201);
    const portalLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.company", pin: "135791" },
    });
    const queue = await request(base, "/api/portal/timesheets", { token: portalLogin.data.token });
    assert.equal(queue.data.timesheets.length, 1);
    assert.equal(queue.data.timesheets[0].workerName, "Crew One");
    assert.equal(queue.data.timesheets[0].projectName, "ZZ Demo Co, 100 Fake St, Dallas — ZZ Demo Yard");
    assert.equal(JSON.stringify(queue.data).includes("House Foreman"), false);
    const portalApprove = await request(base, `/api/portal/timesheets/${houseSheet.data.id}/approve`, {
      method: "POST",
      token: portalLogin.data.token,
      body: { pin: "135791" },
    });
    assert.equal(portalApprove.response.status, 403);
    const portalFlag = await request(base, `/api/portal/timesheets/${houseSheet.data.id}/flag`, {
      method: "POST",
      token: portalLogin.data.token,
      body: { pin: "135791", note: "No." },
    });
    assert.equal(portalFlag.response.status, 403);

    const crewApprove = await request(base, `/api/admin/timesheets/${crewSheet.data.id}/approve`, {
      method: "POST",
      token: adminToken,
      body: { password: "correct-horse" },
    });
    assert.equal(crewApprove.response.status, 403);
    const wrongPassword = await request(base, `/api/admin/timesheets/${houseSheet.data.id}/approve`, {
      method: "POST",
      token: adminToken,
      body: { password: "wrong-horse" },
    });
    assert.equal(wrongPassword.response.status, 400);
    const approved = await request(base, `/api/admin/timesheets/${houseSheet.data.id}/approve`, {
      method: "POST",
      token: adminToken,
      body: { password: "correct-horse" },
    });
    assert.equal(approved.response.status, 200);
    assert.equal(approved.data.approvedBy, "ZZ Office");
    assert.throws(
      () => db.prepare("UPDATE timesheets SET notes = 'x' WHERE id = ?").run(houseSheet.data.id),
      /locked/,
    );

    const blank = await request(base, `/api/admin/punches/${crewPunch}/correct`, {
      method: "POST",
      token: adminToken,
      body: { clockInAt: `${monday}T16:00:00.000Z`, reason: "   " },
    });
    assert.equal(blank.response.status, 400);
    const missing = await request(base, `/api/admin/punches/${crewPunch}/correct`, {
      method: "POST",
      token: adminToken,
      body: { clockInAt: `${monday}T16:00:00.000Z` },
    });
    assert.equal(missing.response.status, 400);
    const corrected = await request(base, `/api/admin/punches/${crewPunch}/correct`, {
      method: "POST",
      token: adminToken,
      body: { clockInAt: `${monday}T16:00:00.000Z`, reason: "Foreman called about a late start." },
    });
    assert.equal(corrected.response.status, 200);
    const stored = db.prepare("SELECT clock_in_at, original_clock_in_at, correction_reason FROM punches WHERE id = ?").get(crewPunch);
    assert.equal(stored.original_clock_in_at, `${monday}T15:00:00.000Z`);
    assert.equal(stored.clock_in_at, `${monday}T16:00:00.000Z`);
    assert.equal(stored.correction_reason, "Foreman called about a late start.");
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(crewSheet.data.id), undefined);
    const resigned = await request(base, "/api/week", { token: crewLogin.data.token });
    assert.equal(resigned.data.submission, null);
    assert.ok(resigned.data.reset);
    const again = await request(base, "/api/timesheets", {
      method: "POST",
      token: crewLogin.data.token,
      body: { signature: "Crew One" },
    });
    assert.equal(again.response.status, 201);
    const back = await request(base, "/api/portal/timesheets", { token: portalLogin.data.token });
    assert.equal(back.data.timesheets.some((row) => row.workerName === "Crew One"), true);
    assert.equal(JSON.stringify(back.data).includes("correction_reason"), false);

    const houseCorrect = await request(base, "/api/admin/week", { token: adminToken });
    const houseProject = houseCorrect.data.employees.find((person) => person.name === "House Foreman").projects[0];
    const housePunchId = houseProject.punches[0].id;
    const cleared = await request(base, `/api/admin/punches/${housePunchId}/correct`, {
      method: "POST",
      token: adminToken,
      body: { clockOutAt: `${monday}T21:00:00.000Z`, reason: "Foreman called about the clock out." },
    });
    assert.equal(cleared.response.status, 200);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(houseSheet.data.id), undefined);
    const houseAgain = await request(base, "/api/timesheets", {
      method: "POST",
      token: houseLogin.data.token,
      body: { signature: "House Foreman" },
    });
    assert.equal(houseAgain.response.status, 201);
    const stillOut = await request(base, "/api/portal/timesheets", { token: portalLogin.data.token });
    assert.equal(stillOut.data.timesheets.some((row) => row.id === houseAgain.data.id), false);
    const office = await request(base, "/api/admin/week", { token: adminToken });
    const waiting = office.data.employees.find((person) => person.name === "House Foreman").projects[0];
    assert.equal(waiting.inHouse, true);
    assert.equal(waiting.approval.status, "waiting");
    assert.equal(waiting.timesheetId, houseAgain.data.id);

    const activity = await request(base, "/api/admin/activity?limit=20", { token: adminToken });
    const actions = activity.data.entries.map((entry) => entry.action);
    assert.ok(actions.includes("timesheet.approve"));
    assert.ok(actions.includes("punch.correct"));
    assert.equal(JSON.stringify(activity.data).includes("correct-horse"), false);
    const spec = fs.readFileSync(new URL("../docs/hours-correction-spec.md", import.meta.url), "utf8");
    assert.match(spec, /calls the office/);
    assert.match(spec, /non-empty reason/);
    assert.match(spec, /Fix hours/);
    const rule = fs.readFileSync(new URL("../docs/admin-design-rule.md", import.meta.url), "utf8");
    assert.match(rule, /command line/);
    assert.match(rule, /Fix hours/);
    const adminPage = fs.readFileSync(new URL("../public/admin.js", import.meta.url), "utf8");
    assert.match(adminPage, /Fix hours/);
    assert.match(adminPage, /textContent = "Approve"/);
    assert.doesNotMatch(adminPage, /\/api\/agent\/commands/);
    const page = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.match(page, /The office changed your hours\. You'll need to sign again\./);
  } finally {
    await harness.close();
  }
});

test("crew assignment save accepts the in-house foreman box", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "zzdemo", name: "zzdemo", pin: "246810" });
    const project = createProject(db, { name: "ZZ Demo Yard" });
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const saved = await request(base, `/api/admin/employees/${worker.id}/assignment`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { projectId: project.id, foreman: "ZZ Foreman", inHouseForeman: true },
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.data.inHouseForeman, true);
    assert.equal(saved.data.foreman, "ZZ Foreman");
    assert.equal(saved.data.projectName, "ZZ Demo Yard");
    const row = db.prepare("SELECT in_house_foreman, assigned_foreman, assigned_project_id FROM employees WHERE id = ?").get(worker.id);
    assert.equal(row.in_house_foreman, 1);
    assert.equal(row.assigned_foreman, "ZZ Foreman");
    assert.equal(row.assigned_project_id, project.id);
    const listed = await request(base, "/api/admin/assignments", { token: adminLogin.data.token });
    const shown = listed.data.workers.find((person) => person.id === worker.id);
    assert.equal(shown.inHouseForeman, true);
    assert.equal(shown.foreman, "ZZ Foreman");
    assert.equal(shown.projectId, project.id);
  } finally {
    await harness.close();
  }
});
