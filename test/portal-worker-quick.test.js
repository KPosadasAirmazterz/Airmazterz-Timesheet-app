process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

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
import { encryptString } from "../server/field-crypto.js";
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";
import { addDays, weekEndingForInstant, weekStartMonday } from "../server/time.js";

const PAY_KEY = /^(pay|payrate|pay_rate|margin|hourlyrate|hourly_rate|grossmargin|ssn|tin|email|note|billrate|billrates)$/i;

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-quick-"));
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
  const text = await response.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }
  return { response, data, text };
}

function assertNoPrivateLeak(value, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPrivateLeak(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assert.equal(PAY_KEY.test(key), false, `${path}.${key}`);
    assertNoPrivateLeak(child, `${path}.${key}`);
  }
}

function insertClosedPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours);
}

function insertOpenPunch(db, { employeeId, projectId, clockIn }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, NULL, NULL, 'no_location', NULL)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn);
}

function insertTimesheet(db, { employeeId, projectId, weekEnding, total, approved = false }) {
  db.prepare(
    `INSERT INTO timesheets (
       id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
       date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at, approved_at
     ) VALUES (?, ?, ?, ?, 'Test Foreman', 'crew note', 'Test Foreman', ?, ?, ?, 0, ?, '[]', ?, ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    weekEnding,
    weekEnding,
    weekEnding,
    total,
    total,
    new Date().toISOString(),
    approved ? new Date().toISOString() : null,
  );
}

test("partner worker quick view is company-scoped and hides pay and private fields", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const hvac = await createEmployee(db, {
      username: "ana.hvac",
      name: "Ana HVAC",
      pin: "246810",
      hourlyRate: 22.5,
      effectiveDate: "2026-12-01",
    });
    const metal = await createEmployee(db, {
      username: "ben.metal",
      name: "Ben Metal",
      pin: "246811",
      hourlyRate: 18.75,
      effectiveDate: "2026-12-01",
    });
    const other = await createEmployee(db, {
      username: "other.worker",
      name: "Other Worker",
      pin: "246814",
      hourlyRate: 22.5,
      effectiveDate: "2026-12-01",
    });
    const inHouse = await createEmployee(db, {
      username: "in.house",
      name: "In House",
      pin: "246815",
    });
    const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
    const otherSite = createProject(db, { name: "Other Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "ZZ Demo Mechanical", ownerId: admin.id, address: "100 Main St", city: "Dallas" },
      "test",
    );
    const otherCompany = createCompany(
      db,
      { name: "ZZ Other Mechanical", ownerId: admin.id, address: "9 Hidden Rd", city: "Fort Worth" },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    assignProject(db, otherSite.id, otherCompany.id, "test");
    db.prepare(
      "UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ?, phone = ?, email = ?, note = ? WHERE id = ?",
    ).run("Commercial HVAC", site.id, "Test Foreman", company.id, "214-555-0100", "ana.fake@example.com", "office note", hvac.id);
    db.prepare(
      "UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?",
    ).run("Sheet Metal", site.id, "Other Foreman", company.id, metal.id);
    db.prepare(
      "UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?",
    ).run("Electrical", otherSite.id, "Other Foreman", otherCompany.id, other.id);
    db.prepare("UPDATE employees SET in_house_foreman = 1, company_id = ?, assigned_project_id = ? WHERE id = ?").run(
      company.id,
      site.id,
      inHouse.id,
    );

    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartMonday(weekEnding);
    insertClosedPunch(db, {
      employeeId: hvac.id,
      projectId: site.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 8,
    });
    insertClosedPunch(db, {
      employeeId: hvac.id,
      projectId: otherSite.id,
      clockIn: `${addDays(monday, 1)}T15:00:00.000Z`,
      clockOut: `${addDays(monday, 1)}T19:00:00.000Z`,
      hours: 4,
    });
    insertTimesheet(db, {
      employeeId: hvac.id,
      projectId: site.id,
      weekEnding: addDays(weekEnding, -7),
      total: 8,
      approved: true,
    });

    await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");
    await setCompanyPortal(db, otherCompany.id, { username: "zz.other", pin: "246810", active: true }, "test");
    await addCompanyForeman(db, company.id, { name: "Test Foreman", pin: "222333" }, "test");

    const anonymous = await request(base, `/api/portal/workers/${hvac.id}`);
    assert.equal(anonymous.response.status, 401);
    assert.equal(anonymous.text.includes("214-555-0100"), false);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminView = await request(base, `/api/portal/workers/${hvac.id}`, { token: adminLogin.data.token });
    assert.equal(adminView.response.status, 403);
    assert.equal(adminView.text.includes("214-555-0100"), false);

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "ana.hvac", pin: "246810" },
    });
    const crewView = await request(base, `/api/portal/workers/${hvac.id}`, { token: crewLogin.data.token });
    assert.equal(crewView.response.status, 403);
    assert.equal(crewView.text.includes("214-555-0100"), false);

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const dash = await request(base, "/api/portal/dashboard", { token: companyLogin.data.token });
    assert.equal(dash.data.sites[0].trades.find((group) => group.trade === "Commercial HVAC").workers[0].id, hvac.id);

    const view = await request(base, `/api/portal/workers/${hvac.id}`, { token: companyLogin.data.token });
    assert.equal(view.response.status, 200);
    assert.equal(view.data.name, "Ana HVAC");
    assert.equal(view.data.trade, "Commercial HVAC");
    assert.equal(Object.hasOwn(view.data, "assignedSite"), false);
    assert.equal(Object.hasOwn(view.data, "siteName"), false);
    assert.equal(view.data.assignedForeman, "Test Foreman");
    assert.equal(view.data.phone, "214-555-0100");
    assert.equal(view.data.thisWeek.total, 8);
    assert.equal(view.data.thisWeek.regular, 8);
    assert.equal(view.data.thisWeek.overtime, 0);
    const mondayHours = view.data.thisWeek.days.find((day) => day.date === monday);
    assert.equal(mondayHours.hours, 8);
    assert.equal(mondayHours.punches.length, 1);
    assert.equal(mondayHours.punches[0].clockInAt, `${monday}T15:00:00.000Z`);
    assert.equal(mondayHours.punches[0].clockOutAt, `${monday}T23:00:00.000Z`);
    assert.equal(mondayHours.punches[0].hours, 8);
    const tuesday = addDays(monday, 1);
    const tuesdayHours = view.data.thisWeek.days.find((day) => day.date === tuesday);
    assert.equal(tuesdayHours.hours, 0);
    assert.deepEqual(tuesdayHours.punches, []);
    assert.equal(view.data.recentTimesheets.length, 1);
    assert.equal(view.data.recentTimesheets[0].total, 8);
    assert.equal(view.data.recentTimesheets[0].approved, true);
    assertNoPrivateLeak(view.data);
    assert.equal(view.text.includes("22.5"), false);
    assert.equal(view.text.includes("18.75"), false);
    assert.equal(view.text.includes("214-555-0100"), true);
    assert.equal(view.text.includes("ana.fake@example.com"), false);
    assert.equal(view.text.includes("office note"), false);
    assert.equal(view.text.includes("Other Yard"), false);
    assert.equal(view.text.includes("crew note"), false);

    const otherWorker = await request(base, `/api/portal/workers/${other.id}`, { token: companyLogin.data.token });
    assert.equal(otherWorker.response.status, 404);
    const hidden = await request(base, `/api/portal/workers/${inHouse.id}`, { token: companyLogin.data.token });
    assert.equal(hidden.response.status, 404);

    const otherLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.other", pin: "246810" },
    });
    const stolen = await request(base, `/api/portal/workers/${hvac.id}`, { token: otherLogin.data.token });
    assert.equal(stolen.response.status, 404);
    assert.equal(stolen.text.includes("Ana HVAC"), false);
    assert.equal(stolen.text.includes("214-555-0100"), false);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Test Foreman", pin: "222333" },
    });
    const ownCrew = await request(base, `/api/portal/workers/${hvac.id}`, { token: foremanLogin.data.token });
    assert.equal(ownCrew.response.status, 200);
    assert.equal(ownCrew.data.phone, "214-555-0100");
    const blankPhone = await request(base, `/api/portal/workers/${metal.id}`, { token: companyLogin.data.token });
    assert.equal(blankPhone.response.status, 200);
    assert.equal(blankPhone.data.phone, "");
    db.prepare("UPDATE employees SET phone = ? WHERE id = ?").run(encryptString("214-555-0199"), metal.id);
    const encrypted = await request(base, `/api/portal/workers/${metal.id}`, { token: companyLogin.data.token });
    assert.equal(encrypted.response.status, 200);
    assert.equal(encrypted.data.phone, "214-555-0199");
    assert.equal(encrypted.text.includes("v1:"), false);
    const otherCrew = await request(base, `/api/portal/workers/${metal.id}`, { token: foremanLogin.data.token });
    assert.equal(otherCrew.response.status, 404);
    assert.equal(otherCrew.text.includes("214-555-0199"), false);
  } finally {
    await harness.close();
  }
});

test("partner worker week lists each company punch and marks an open punch still in", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const hvac = await createEmployee(db, {
      username: "ana.hvac",
      name: "Ana HVAC",
      pin: "246810",
    });
    const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
    const otherSite = createProject(db, { name: "Other Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "ZZ Demo Mechanical", ownerId: admin.id, address: "100 Main St", city: "Dallas" },
      "test",
    );
    const otherCompany = createCompany(
      db,
      { name: "ZZ Other Mechanical", ownerId: admin.id, address: "9 Hidden Rd", city: "Fort Worth" },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    assignProject(db, otherSite.id, otherCompany.id, "test");
    db.prepare(
      "UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?",
    ).run("Commercial HVAC", site.id, "Test Foreman", company.id, hvac.id);

    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartMonday(weekEnding);
    const tuesday = addDays(monday, 1);
    insertClosedPunch(db, {
      employeeId: hvac.id,
      projectId: site.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T18:00:00.000Z`,
      hours: 4,
    });
    insertClosedPunch(db, {
      employeeId: hvac.id,
      projectId: site.id,
      clockIn: `${monday}T19:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 4,
    });
    insertClosedPunch(db, {
      employeeId: hvac.id,
      projectId: otherSite.id,
      clockIn: `${tuesday}T15:00:00.000Z`,
      clockOut: `${tuesday}T19:00:00.000Z`,
      hours: 4,
    });
    insertOpenPunch(db, {
      employeeId: hvac.id,
      projectId: site.id,
      clockIn: `${tuesday}T15:00:00.000Z`,
    });
    await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const view = await request(base, `/api/portal/workers/${hvac.id}`, { token: companyLogin.data.token });
    assert.equal(view.response.status, 200);
    const mondayHours = view.data.thisWeek.days.find((day) => day.date === monday);
    assert.equal(mondayHours.hours, 8);
    assert.equal(mondayHours.punches.length, 2);
    assert.equal(mondayHours.punches[0].clockInAt, `${monday}T14:00:00.000Z`);
    assert.equal(mondayHours.punches[0].clockOutAt, `${monday}T18:00:00.000Z`);
    assert.equal(mondayHours.punches[1].clockInAt, `${monday}T19:00:00.000Z`);
    assert.equal(mondayHours.punches[1].clockOutAt, `${monday}T23:00:00.000Z`);
    const tuesdayHours = view.data.thisWeek.days.find((day) => day.date === tuesday);
    assert.equal(tuesdayHours.hours, 0);
    assert.equal(tuesdayHours.punches.length, 1);
    assert.equal(tuesdayHours.punches[0].clockInAt, `${tuesday}T15:00:00.000Z`);
    assert.equal(tuesdayHours.punches[0].clockOutAt, null);
    assert.equal(tuesdayHours.punches[0].hours, null);
    assert.equal(view.data.thisWeek.total, 8);
    assert.equal(view.text.includes("Other Yard"), false);
    assert.equal(view.text.includes(`${tuesday}T19:00:00.000Z`), false);
  } finally {
    await harness.close();
  }
});
