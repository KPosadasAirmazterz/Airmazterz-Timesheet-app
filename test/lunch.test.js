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
import { addDays, weekEndingForDate, weekEndingForInstant, weekStartForEnding } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-lunch-"));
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

function insertPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours);
}

async function seed(db) {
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
  const worker = await createEmployee(db, {
    username: "mario.lopez",
    name: "Mario Lopez",
    pin: "246810",
    hourlyRate: 20,
    effectiveDate: "2026-01-01",
  });
  const company = createCompany(
    db,
    { name: "North Client", ownerId: admin.id, city: "Dallas", billRates: [{ trade: "Welding", rate: 40 }] },
    "test",
  );
  const project = createProject(db, { name: "Warehouse", ownerId: admin.id, companyId: company.id });
  assignProject(db, project.id, company.id, "test");
  db.prepare("UPDATE employees SET assigned_project_id = ?, company_id = ?, trade = ? WHERE id = ?").run(
    project.id,
    company.id,
    "Welding",
    worker.id,
  );
  return { superAdmin, admin, worker, company, project };
}

test("lunch defaults off and deducts once per worked day with a zero floor", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seed(db);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T18:00:00.000Z`,
      hours: 4,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T19:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 4,
    });
    const shortDay = addDays(monday, 1);
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${shortDay}T15:00:00.000Z`,
      clockOut: `${shortDay}T15:20:00.000Z`,
      hours: 0.33,
    });

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;
    const before = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token },
    );
    assert.equal(before.response.status, 200, before.data?.error);
    assert.equal(before.data.lunchMinutes, 0);
    assert.equal(before.data.thisWeek.days.find((day) => day.date === monday).hours, 8);
    assert.equal(before.data.thisWeek.total, 8.33);

    const saved = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token,
      body: { minutes: 30 },
    });
    assert.equal(saved.response.status, 200, saved.data?.error);
    assert.equal(saved.data.lunchMinutes, 30);

    const after = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEnding}`,
      { token },
    );
    const mondayRow = after.data.thisWeek.days.find((day) => day.date === monday);
    assert.equal(mondayRow.hours, 7.5);
    assert.equal(mondayRow.lunchMinutes, 30);
    assert.equal(mondayRow.punches.length, 2);
    const shortRow = after.data.thisWeek.days.find((day) => day.date === shortDay);
    assert.equal(shortRow.hours, 0);
    assert.equal(shortRow.lunchMinutes, 20);
    assert.equal(after.data.thisWeek.total, 7.5);

    const activity = await request(base, "/api/admin/activity?limit=10", { token });
    const logged = activity.data.entries.find((entry) => entry.action === "employee.set_lunch");
    assert.ok(logged);
    assert.equal(logged.actor, "Office Admin (office.admin)");
    assert.equal(logged.after.lunchMinutes, 30);
  } finally {
    await harness.close();
  }
});

test("changing lunch applies from the previous week start and leaves earlier days alone", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seed(db);
    const weekEnding = weekEndingForInstant(new Date());
    const previousStart = addDays(weekStartForEnding(weekEnding), -7);
    const before = addDays(previousStart, -1);
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${before}T14:00:00.000Z`,
      clockOut: `${before}T22:00:00.000Z`,
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${previousStart}T14:00:00.000Z`,
      clockOut: `${previousStart}T22:00:00.000Z`,
      hours: 8,
    });
    db.prepare(
      `INSERT INTO lunch_settings (id, employee_id, minutes, effective_date, created_at)
       VALUES (?, ?, 30, ?, ?)`,
    ).run(crypto.randomUUID(), worker.id, before, new Date().toISOString());

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;
    const changed = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token,
      body: { minutes: 60 },
    });
    assert.equal(changed.response.status, 200, changed.data?.error);
    assert.equal(changed.data.lunchEffectiveDate, previousStart);

    const earlierWeek = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEndingForDate(before)}`,
      { token },
    );
    const previousWeek = await request(
      base,
      `/api/admin/companies/${company.id}/workers/${worker.id}?weekEnding=${weekEndingForDate(previousStart)}`,
      { token },
    );
    const earlier = earlierWeek.data.thisWeek.days.find((day) => day.date === before);
    const later = previousWeek.data.thisWeek.days.find((day) => day.date === previousStart);
    assert.equal(earlier.hours, 7.5);
    assert.equal(earlier.lunchMinutes, 30);
    assert.equal(later.hours, 7);
    assert.equal(later.lunchMinutes, 60);
  } finally {
    await harness.close();
  }
});

test("changing lunch clears a signed week so the worker signs again", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seed(db);
    db.prepare("UPDATE employees SET assigned_foreman = ? WHERE id = ?").run("Site Foreman", worker.id);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    const previousEnding = addDays(weekEnding, -7);
    const previousStart = weekStartForEnding(previousEnding);
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${previousStart}T14:00:00.000Z`,
      clockOut: `${previousStart}T22:00:00.000Z`,
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T14:00:00.000Z`,
      clockOut: `${monday}T22:00:00.000Z`,
      hours: 8,
    });
    const previousSheetId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature,
         signature_date, date_submitted, regular_hours, overtime_hours, total_hours,
         days_json, submitted_at, approved_at
       ) VALUES (?, ?, ?, ?, 'Site Foreman', '', 'Mario Lopez', ?, ?, 8, 0, 8, '[]', ?, ?)`,
    ).run(
      previousSheetId,
      worker.id,
      project.id,
      previousEnding,
      previousEnding,
      previousEnding,
      new Date().toISOString(),
      new Date().toISOString(),
    );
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

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const changed = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { minutes: 30 },
    });
    assert.equal(changed.response.status, 200, changed.data?.error);
    assert.equal(changed.data.resigned, true);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id), undefined);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(previousSheetId), undefined);
    const week = await request(base, "/api/week", { token: workerLogin.data.token });
    assert.equal(week.data.submission, null);
    assert.ok(week.data.reset);
    assert.equal(week.data.total, 7.5);

    const resigned = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "Mario Lopez" },
    });
    assert.equal(resigned.response.status, 201, resigned.data?.error);
    const same = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { minutes: 30 },
    });
    assert.equal(same.response.status, 200, same.data?.error);
    assert.equal(same.data.resigned, false);
    assert.ok(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(resigned.data.id));
  } finally {
    await harness.close();
  }
});

test("only office admins can set lunch, and invoice and overtime use the deducted hours", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { worker, company, project } = await seed(db);
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartForEnding(weekEnding);
    for (let index = 0; index < 5; index += 1) {
      const day = addDays(monday, index);
      insertPunch(db, {
        employeeId: worker.id,
        projectId: project.id,
        clockIn: `${day}T13:00:00.000Z`,
        clockOut: `${day}T21:30:00.000Z`,
        hours: 8.5,
      });
    }

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "mario.lopez", pin: "246810" },
    });
    const denied = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token: workerLogin.data.token,
      body: { minutes: 30 },
    });
    assert.equal(denied.response.status, 403);

    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "north.client", pin: "135790", active: true },
    });
    await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { name: "Site Foreman", pin: "222333" },
    });
    const partnerLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", pin: "135790" },
    });
    const partnerDenied = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token: partnerLogin.data.token,
      body: { minutes: 30 },
    });
    assert.equal(partnerDenied.response.status, 403);
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.client", foreman: "Site Foreman", pin: "222333" },
    });
    const foremanDenied = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token: foremanLogin.data.token,
      body: { minutes: 30 },
    });
    assert.equal(foremanDenied.response.status, 403);

    const rawWeek = await request(base, `/api/admin/week?weekEnding=${weekEnding}`, { token: adminLogin.data.token });
    const rawPerson = rawWeek.data.employees.find((row) => row.name === "Mario Lopez");
    assert.equal(rawPerson.total, 42.5);
    assert.equal(rawPerson.overtime, 2.5);

    const saved = await request(base, `/api/admin/employees/${worker.id}/lunch`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { minutes: 30 },
    });
    assert.equal(saved.response.status, 200, saved.data?.error);

    const week = await request(base, `/api/admin/week?weekEnding=${weekEnding}`, { token: adminLogin.data.token });
    const person = week.data.employees.find((row) => row.name === "Mario Lopez");
    assert.equal(person.total, 40);
    assert.equal(person.overtime, 0);
    assert.equal(person.regular, 40);

    const superLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "p.mireles", pin: "correct-horse" },
    });
    const invoice = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token: superLogin.data.token });
    assert.equal(invoice.response.status, 200, invoice.data?.error);
    const invoiceText = JSON.stringify(invoice.data);
    assert.equal(invoiceText.includes("Mario Lopez"), true);
    const companyBlock = invoice.data.companies.find((row) => row.companyName === "North Client" || row.name === "North Client");
    const line = JSON.stringify(companyBlock || invoice.data);
    assert.equal(line.includes("40"), true);

    const partnerView = await request(base, `/api/portal/workers/${worker.id}`, { token: partnerLogin.data.token });
    assert.equal(partnerView.response.status, 200, partnerView.data?.error);
    assert.equal(partnerView.data.thisWeek.total, 40);
    assert.equal(partnerView.data.thisWeek.days.find((day) => day.date === monday).lunchMinutes, 30);
  } finally {
    await harness.close();
  }
});
