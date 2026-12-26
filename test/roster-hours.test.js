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
import { hoursBetween } from "../server/hours.js";
import { addDays, weekEndingForInstant, weekStartForEnding } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-roster-hours-"));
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

function insertClosedPunch(db, { employeeId, projectId, clockIn, clockOut }) {
  const id = crypto.randomUUID();
  const hours = hoursBetween(clockIn, clockOut);
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(id, employeeId, projectId, clockIn, clockOut, hours);
  return { id, hours };
}

async function seedOffice(db) {
  const superAdmin = await createEmployee(db, {
    username: "p.mireles",
    name: "Patrick Mireles",
    pin: "correct-horse",
    role: "admin",
  });
  const admin = await createEmployee(db, {
    username: "office.admin",
    name: "Office Admin",
    pin: "correct-horse",
    role: "admin",
  });
  const worker = await createEmployee(db, { username: "mario.lopez", name: "Mario Lopez", pin: "246810" });
  const company = createCompany(db, { name: "North Client", ownerId: admin.id, city: "Dallas" }, "test");
  const project = createProject(db, { name: "Warehouse", ownerId: admin.id, companyId: company.id });
  assignProject(db, project.id, company.id, "test");
  db.prepare("UPDATE employees SET assigned_project_id = ?, company_id = ?, assigned_foreman = ? WHERE id = ?").run(
    project.id,
    company.id,
    "Site Foreman",
    worker.id,
  );
  return { superAdmin, admin, worker, company, project };
}

test("roster hours list a worker week and only office admins can read or edit punches", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seedOffice(db);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    const punch = insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T22:00:00.000Z`,
    });

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const superLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "p.mireles", pin: "correct-horse" },
    });
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "mario.lopez", pin: "246810" },
    });
    assert.equal(adminLogin.data.employee.role, "admin");
    assert.equal(superLogin.data.employee.role, "superadmin");

    const listed = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: adminLogin.data.token },
    );
    assert.equal(listed.response.status, 200, listed.data?.error);
    assert.equal(listed.data.timeZone, "America/Chicago");
    assert.equal(listed.data.thisWeek.total, punch.hours);
    const mondayRow = listed.data.thisWeek.days.find((day) => day.date === monday);
    assert.equal(mondayRow.punches.length, 1);
    assert.equal(mondayRow.punches[0].id, punch.id);
    assert.equal(listed.data.name, "Mario Lopez");

    const superListed = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: superLogin.data.token },
    );
    assert.equal(superListed.response.status, 200);

    const crewHours = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: workerLogin.data.token },
    );
    assert.equal(crewHours.response.status, 403);
    const crewEdit = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token: workerLogin.data.token,
      body: { clockOutAt: `${monday}T21:00:00.000Z`, note: "Crew should not edit" },
    });
    assert.equal(crewEdit.response.status, 403);

    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "north.client", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200, portal.data?.error);
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { name: "Site Foreman", pin: "222333" },
    });
    assert.equal(foreman.response.status, 201, foreman.data?.error);

    const partnerLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", pin: "135790" },
    });
    assert.equal(partnerLogin.response.status, 200, partnerLogin.data?.error);
    const partnerHours = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: partnerLogin.data.token },
    );
    assert.equal(partnerHours.response.status, 403);
    const partnerEdit = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token: partnerLogin.data.token,
      body: { clockOutAt: `${monday}T21:00:00.000Z`, note: "Partner should not edit" },
    });
    assert.equal(partnerEdit.response.status, 403);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", foreman: "Site Foreman", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200, foremanLogin.data?.error);
    const foremanHours = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: foremanLogin.data.token },
    );
    assert.equal(foremanHours.response.status, 403);
    const foremanEdit = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token: foremanLogin.data.token,
      body: { clockOutAt: `${monday}T21:00:00.000Z`, note: "Foreman should not edit" },
    });
    assert.equal(foremanEdit.response.status, 403);
  } finally {
    await harness.close();
  }
});

test("admin punch edit validates times, recomputes hours, and writes the audit log", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seedOffice(db);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    const punch = insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T22:00:00.000Z`,
    });
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;

    const missingNote = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token,
      body: {
        clockInAt: `${monday}T14:00:00.000Z`,
        clockOutAt: `${monday}T20:00:00.000Z`,
        note: "",
      },
    });
    assert.equal(missingNote.response.status, 400);
    assert.equal(missingNote.data.error, "A note is required.");

    const reversed = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token,
      body: {
        clockInAt: `${monday}T22:00:00.000Z`,
        clockOutAt: `${monday}T14:00:00.000Z`,
        note: "Backwards",
      },
    });
    assert.equal(reversed.response.status, 400);
    assert.equal(reversed.data.error, "Clock out must be after clock in.");

    const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const insane = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token,
      body: { clockInAt: future, clockOutAt: new Date(Date.parse(future) + 3600000).toISOString(), note: "Too far" },
    });
    assert.equal(insane.response.status, 400);
    assert.match(insane.data.error, /cannot be more than a day in the future/);

    const edited = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token,
      body: {
        clockInAt: `${monday}T14:00:00.000Z`,
        clockOutAt: `${monday}T20:00:00.000Z`,
        note: "Left an hour early",
      },
    });
    assert.equal(edited.response.status, 200, edited.data?.error);
    assert.equal(edited.data.hours, 6);
    assert.equal(edited.data.weeklyTotal, 6);
    const stored = db.prepare("SELECT clock_in_at, clock_out_at, hours FROM punches WHERE id = ?").get(punch.id);
    assert.equal(stored.clock_out_at, `${monday}T20:00:00.000Z`);
    assert.equal(stored.hours, 6);

    const hours = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token },
    );
    assert.equal(hours.response.status, 200);
    assert.equal(hours.data.thisWeek.total, 6);
    assert.equal(hours.data.thisWeek.regular, 6);
    const mondayRow = hours.data.thisWeek.days.find((day) => day.date === monday);
    assert.equal(mondayRow.hours, 6);
    assert.equal(mondayRow.punches[0].hours, 6);
    assert.equal(mondayRow.punches[0].editNote, "Left an hour early");
    assert.equal(mondayRow.punches[0].editedBy, "Office Admin (office.admin)");
    assert.ok(mondayRow.punches[0].editedAt);

    const activity = await request(base, "/api/admin/activity?limit=20", { token });
    const corrected = activity.data.entries.find((entry) => entry.action === "punch.correct");
    assert.ok(corrected);
    assert.equal(corrected.actor, "Office Admin (office.admin)");
    assert.equal(corrected.before.clockInAt, `${monday}T14:00:00.000Z`);
    assert.equal(corrected.before.clockOutAt, `${monday}T22:00:00.000Z`);
    assert.equal(corrected.after.clockInAt, `${monday}T14:00:00.000Z`);
    assert.equal(corrected.after.clockOutAt, `${monday}T20:00:00.000Z`);
    assert.equal(corrected.after.reason, "Left an hour early");
    assert.equal(corrected.after.name, "Mario Lopez");
  } finally {
    await harness.close();
  }
});

test("editing hours on an approved week clears the signature and live invoice hours follow the punches", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seedOffice(db);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    const punch = insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T22:00:00.000Z`,
    });
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "north.client", pin: "135790", active: true },
    });
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "mario.lopez", pin: "246810" },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "Mario Lopez" },
    });
    assert.equal(submitted.response.status, 201, submitted.data?.error);
    const partnerLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", pin: "135790" },
    });
    const approved = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: partnerLogin.data.token,
      body: { pin: "135790" },
    });
    assert.equal(approved.response.status, 200, approved.data?.error);
    assert.ok(db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at);

    const superLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "p.mireles", pin: "correct-horse" },
    });
    const beforeInvoice = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, {
      token: superLogin.data.token,
    });
    assert.equal(beforeInvoice.response.status, 200, beforeInvoice.data?.error);

    const edited = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token: adminToken,
      body: {
        clockInAt: `${monday}T15:00:00.000Z`,
        clockOutAt: `${monday}T22:00:00.000Z`,
        note: "Started an hour late",
      },
    });
    assert.equal(edited.response.status, 200, edited.data?.error);
    assert.equal(edited.data.hours, 7);
    assert.equal(edited.data.resigned, true);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id), undefined);

    const afterInvoice = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, {
      token: superLogin.data.token,
    });
    assert.equal(afterInvoice.response.status, 200, afterInvoice.data?.error);
    const invoiceText = JSON.stringify(afterInvoice.data);
    assert.equal(invoiceText.includes("Mario Lopez"), true);
    const hours = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: adminToken },
    );
    assert.equal(hours.data.thisWeek.total, 7);

    const nextWeek = addDays(weekEnding, 7);
    const empty = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${nextWeek}`,
      { token: adminToken },
    );
    assert.equal(empty.response.status, 200);
    assert.equal(empty.data.thisWeek.total, 0);
  } finally {
    await harness.close();
  }
});

test("edit notes are required, shown to the company partner, and hidden from other companies and foremen", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seedOffice(db);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    const punch = insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T22:00:00.000Z`,
    });
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const edited = await request(base, `/api/admin/punches/${punch.id}/edit`, {
      method: "POST",
      token: adminToken,
      body: {
        clockInAt: `${monday}T14:00:00.000Z`,
        clockOutAt: `${monday}T21:00:00.000Z`,
        note: "Left after the pour",
      },
    });
    assert.equal(edited.response.status, 200, edited.data?.error);

    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "north.client", pin: "135790", active: true },
    });
    await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Site Foreman", pin: "222333" },
    });

    const adminView = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token: adminToken },
    );
    const adminPunch = adminView.data.thisWeek.days.find((day) => day.date === monday).punches[0];
    assert.equal(adminPunch.editNote, "Left after the pour");
    assert.equal(adminPunch.editedBy, "Office Admin (office.admin)");
    assert.ok(adminPunch.editedAt);

    const partnerLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", pin: "135790" },
    });
    const partnerView = await request(base, `/api/portal/workers/${worker.id}`, { token: partnerLogin.data.token });
    assert.equal(partnerView.response.status, 200, partnerView.data?.error);
    const partnerPunch = partnerView.data.thisWeek.days.find((day) => day.date === monday).punches[0];
    assert.equal(partnerPunch.editNote, "Left after the pour");
    assert.equal(partnerPunch.editedBy, "Office Admin (office.admin)");
    assert.ok(partnerPunch.editedAt);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", foreman: "Site Foreman", pin: "222333" },
    });
    const foremanView = await request(base, `/api/portal/workers/${worker.id}`, { token: foremanLogin.data.token });
    assert.equal(foremanView.response.status, 200, foremanView.data?.error);
    const foremanPunch = foremanView.data.thisWeek.days.find((day) => day.date === monday).punches[0];
    assert.equal(Object.hasOwn(foremanPunch, "editNote"), false);
    assert.equal(JSON.stringify(foremanView.data).includes("Left after the pour"), false);

    const otherAdmin = await createEmployee(db, {
      username: "other.admin",
      name: "Other Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const otherCompany = createCompany(db, { name: "South Client", ownerId: otherAdmin.id }, "test");
    await request(base, `/api/admin/companies/${otherCompany.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "south.client", pin: "246801", active: true },
    });
    const otherLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "south.client", pin: "246801" },
    });
    const stolen = await request(base, `/api/portal/workers/${worker.id}`, { token: otherLogin.data.token });
    assert.equal(stolen.response.status, 404);
    assert.equal(JSON.stringify(stolen.data).includes("Left after the pour"), false);
  } finally {
    await harness.close();
  }
});
