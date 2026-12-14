import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { priceLine } from "../server/invoice.js";
import { addDays, todayChicago, weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-invoice-"));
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

function at(monday, dayOffset, hourUtc, minute = 0) {
  const [year, month, day] = addDays(monday, dayOffset).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, hourUtc, minute)).toISOString();
}

function insertPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.7, -96.8, 15, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    clockIn,
    clockOut,
    hours,
    clockIn,
    clockOut ? "captured" : null,
    clockOut ? 32.71 : null,
    clockOut ? -96.81 : null,
    clockOut ? 20 : null,
    clockOut,
  );
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      continue;
    }
    if (ch === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((parsed) => !(parsed.length === 1 && parsed[0] === ""));
}

function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function sumBy(rows, key) {
  return round2(rows.reduce((sum, row) => sum + Number(row[key]), 0));
}

function dayHours(days) {
  return round2(days.reduce((sum, day) => sum + Number(day.hours), 0));
}

test("overtime bills at 1.5x after the rate is rounded to the cent", () => {
  const priced = priceLine(1, 1, 10.01);
  assert.equal(priced.rate, 10.01);
  assert.equal(priced.overtimeRate, 15.02);
  assert.equal(priced.regularAmount, 10.01);
  assert.equal(priced.overtimeAmount, 15.02);
  assert.equal(priced.lineTotal, 25.03);
  assert.equal(priceLine(10, 2, 50).lineTotal, 650);
});

test("invoice roll-ups, day totals, CSV, and admin-only access", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartMonday(weekEnding);
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const ana = await createEmployee(db, {
      username: "ana.ace",
      name: '=Ana "Ace", Jr',
      pin: "246810",
    });
    const ben = await createEmployee(db, { username: "ben.bee", name: "Ben Bee", pin: "135790" });
    const acme = createCompany(
      db,
      { name: "+Acme, LLC", ownerId: admin.id, address: "-100 Main", city: "Dallas" },
      "test",
    );
    const bravo = createCompany(
      db,
      { name: "Bravo Co", ownerId: admin.id, address: "2 Oak", city: "Fort Worth" },
      "test",
    );
    const north = createProject(db, { name: "@North Site", companyId: acme.id });
    const south = createProject(db, { name: "South Site", companyId: bravo.id });
    const yard = createProject(db, { name: "Yard", companyId: bravo.id });
    db.prepare("UPDATE companies SET bill_rate = ? WHERE id = ?").run(50, acme.id);
    db.prepare("UPDATE projects SET bill_rate = ? WHERE id = ?").run(80, south.id);
    const today = todayChicago();
    const rate = db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    rate.run(crypto.randomUUID(), ana.id, 9, "2020-01-01", "2020-01-01T00:00:00.000Z");
    rate.run(crypto.randomUUID(), ana.id, 22.5, addDays(today, -1), "2026-01-02T00:00:00.000Z");
    rate.run(crypto.randomUUID(), ana.id, 99, addDays(today, 30), "2026-12-01T00:00:00.000Z");

    const shift = (employeeId, projectId, day, hours, hourUtc = 15) => {
      insertPunch(db, {
        employeeId,
        projectId,
        clockIn: at(monday, day, hourUtc),
        clockOut: at(monday, day, hourUtc + hours),
        hours,
      });
    };
    shift(ana.id, north.id, 0, 10);
    shift(ana.id, north.id, 1, 10);
    shift(ana.id, north.id, 2, 10);
    shift(ana.id, south.id, 3, 10);
    shift(ana.id, south.id, 4, 10);
    shift(ben.id, north.id, 0, 8, 16);
    insertPunch(db, {
      employeeId: ben.id,
      projectId: south.id,
      clockIn: at(monday, 0, 23, 30),
      clockOut: at(monday, 1, 3, 30),
      hours: 4,
    });
    shift(ben.id, yard.id, 5, 2);
    insertPunch(db, {
      employeeId: ana.id,
      projectId: north.id,
      clockIn: at(monday, 0, 12),
      clockOut: null,
      hours: null,
    });
    db.prepare("UPDATE employees SET assigned_project_id = ? WHERE id = ?").run(north.id, ana.id);

    const punchBefore = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(hours), 0) AS h FROM punches").get();
    const sheetsBefore = db.prepare("SELECT COUNT(*) AS n FROM timesheets").get().n;

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const anon = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`);
    assert.equal(anon.response.status, 401);
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "ana.ace", pin: "246810" },
    });
    const crew = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token: crewLogin.data.token });
    assert.equal(crew.response.status, 403);
    const crewCsv = await request(base, `/api/admin/invoice.csv?weekEnding=${weekEnding}`, { token: crewLogin.data.token });
    assert.equal(crewCsv.response.status, 403);

    await request(base, `/api/admin/companies/${bravo.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "bravo.portal", pin: "135791", active: true },
    });
    const portalLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "bravo.portal", pin: "135791" },
    });
    assert.equal(portalLogin.response.status, 200);
    const portal = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token: portalLogin.data.token });
    assert.equal(portal.response.status, 401);
    const portalCsv = await request(base, `/api/admin/invoice.csv?weekEnding=${weekEnding}`, {
      token: portalLogin.data.token,
    });
    assert.equal(portalCsv.response.status, 401);

    const week = await request(base, "/api/week", { token: crewLogin.data.token });
    assert.equal(week.response.status, 200);
    assert.equal(week.text.includes("payRate"), false);
    assert.equal(week.text.includes("billRate"), false);
    assert.equal(week.text.includes("22.5"), false);
    assert.equal(week.text.includes("lineTotal"), false);
    const queue = await request(base, "/api/portal/timesheets", { token: portalLogin.data.token });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.text.includes("payRate"), false);
    assert.equal(queue.text.includes("billRate"), false);
    assert.equal(queue.text.includes("22.5"), false);

    const preview = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token: adminToken });
    assert.equal(preview.response.status, 200);
    const payload = preview.data;
    assert.equal(payload.weekEnding, weekEnding);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'invoice.csv'").get().n, 0);

    const projects = payload.companies.flatMap((company) => company.projects);
    const findProject = (name) => projects.find((project) => project.projectName === name);
    const northRow = findProject("@North Site");
    const southRow = findProject("South Site");
    const yardRow = findProject("Yard");
    const anaNorth = northRow.workers.find((worker) => worker.employeeId === ana.id);
    const anaSouth = southRow.workers.find((worker) => worker.employeeId === ana.id);
    const benNorth = northRow.workers.find((worker) => worker.employeeId === ben.id);
    const benSouth = southRow.workers.find((worker) => worker.employeeId === ben.id);
    const benYard = yardRow.workers.find((worker) => worker.employeeId === ben.id);

    assert.equal(anaNorth.regular, 30);
    assert.equal(anaNorth.overtime, 0);
    assert.equal(anaNorth.total, 30);
    assert.equal(anaSouth.regular, 10);
    assert.equal(anaSouth.overtime, 10);
    assert.equal(anaSouth.total, 20);
    assert.equal(anaNorth.payRate, 22.5);
    assert.equal(anaSouth.billRate, 80);
    assert.equal(anaSouth.overtimeRate, 120);
    assert.equal(anaSouth.lineTotal, 2000);
    assert.equal(anaNorth.billRate, 50);
    assert.equal(anaNorth.lineTotal, 1500);
    assert.equal(benNorth.payRate, null);
    assert.equal(benYard.billRate, null);
    assert.equal(benYard.lineTotal, null);
    assert.equal(northRow.projectLabel, "+Acme, LLC, -100 Main, Dallas — @North Site");

    for (const project of projects) {
      assert.equal(dayHours(project.days), project.total);
      assert.equal(sumBy(project.workers, "regular"), project.regular);
      assert.equal(sumBy(project.workers, "overtime"), project.overtime);
      assert.equal(sumBy(project.workers, "total"), project.total);
      for (let index = 0; index < 7; index += 1) {
        assert.equal(
          round2(project.workers.reduce((sum, worker) => sum + worker.days[index].hours, 0)),
          project.days[index].hours,
        );
      }
    }
    for (const company of payload.companies) {
      assert.equal(sumBy(company.projects, "regular"), company.regular);
      assert.equal(sumBy(company.projects, "overtime"), company.overtime);
      assert.equal(sumBy(company.projects, "total"), company.total);
      assert.equal(dayHours(company.days), company.total);
    }
    assert.equal(sumBy(payload.companies, "regular"), payload.grand.regular);
    assert.equal(sumBy(payload.companies, "overtime"), payload.grand.overtime);
    assert.equal(sumBy(payload.companies, "total"), payload.grand.total);
    assert.equal(dayHours(payload.grand.days), payload.grand.total);
    assert.equal(payload.grand.regular, 54);
    assert.equal(payload.grand.overtime, 10);
    assert.equal(payload.grand.total, 64);
    for (let index = 0; index < 7; index += 1) {
      assert.equal(
        round2(projects.reduce((sum, project) => sum + project.days[index].hours, 0)),
        payload.grand.days[index].hours,
      );
    }
    assert.deepEqual(
      payload.grand.days.map((day) => day.label),
      ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((name, index) => {
        const [, month, date] = addDays(monday, index).split("-");
        return `${name} ${month}/${date}`;
      }),
    );

    const acmeOnly = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}&companyId=${acme.id}`, {
      token: adminToken,
    });
    assert.equal(acmeOnly.data.companies.length, 1);
    assert.equal(acmeOnly.data.grand.total, acmeOnly.data.companies[0].total);
    assert.equal(acmeOnly.data.companies[0].projects.length, 1);
    assert.equal(acmeOnly.data.companies[0].projects[0].workers.find((worker) => worker.employeeId === ana.id).overtime, 0);

    const badWeek = await request(base, "/api/admin/invoice?weekEnding=2026-12-12", { token: adminToken });
    assert.equal(badWeek.response.status, 400);
    const missing = await request(base, "/api/admin/invoice?companyId=no-such-company", { token: adminToken });
    assert.equal(missing.response.status, 400);

    const csv = await request(base, `/api/admin/invoice.csv?weekEnding=${weekEnding}`, { token: adminToken });
    assert.equal(csv.response.status, 200);
    assert.match(csv.response.headers.get("content-type"), /text\/csv/);
    assert.equal(
      csv.response.headers.get("content-disposition"),
      `attachment; filename="airmazterz-week-${weekEnding}.csv"`,
    );
    const table = parseCsv(csv.text);
    const headers = table[0];
    assert.deepEqual(headers.slice(0, 10), [
      "Week ending",
      "Worker",
      "Project",
      "Company",
      "Site address",
      "Regular hours",
      "Overtime hours",
      "Total hours",
      "Pay rate",
      "Bill rate",
    ]);
    assert.deepEqual(headers.slice(10), payload.grand.days.map((day) => day.label));

    const body = table.slice(1);
    const details = body.filter((row) => !["Project total", "Company total", "Grand total"].includes(row[1]));
    const projectTotals = body.filter((row) => row[1] === "Project total");
    const companyTotals = body.filter((row) => row[1] === "Company total");
    const grandTotals = body.filter((row) => row[1] === "Grand total");
    assert.equal(projectTotals.length, 3);
    assert.equal(companyTotals.length, 2);
    assert.equal(grandTotals.length, 1);
    const firstProject = body.findIndex((row) => row[1] === "Project total");
    const firstCompany = body.findIndex((row) => row[1] === "Company total");
    const grandIndex = body.findIndex((row) => row[1] === "Grand total");
    assert.ok(details.every((_, index) => index < firstProject));
    assert.ok(firstProject < firstCompany);
    assert.ok(firstCompany < grandIndex);
    assert.equal(grandIndex, body.length - 1);

    const anaCsv = details.find((row) => row[1].includes("Ana") && row[2] === "South Site");
    assert.equal(anaCsv[0], weekEnding);
    assert.equal(anaCsv[1], `'=Ana "Ace", Jr`);
    assert.equal(anaCsv[5], "10");
    assert.equal(anaCsv[6], "10");
    assert.equal(anaCsv[7], "20");
    assert.equal(anaCsv[8], "22.5");
    assert.equal(anaCsv[9], "80");
    const benYardCsv = details.find((row) => row[1] === "Ben Bee" && row[2] === "Yard");
    assert.equal(benYardCsv[8], "");
    assert.equal(benYardCsv[9], "");
    const northCsv = details.find((row) => row[2] === "'@North Site");
    assert.equal(northCsv[2], "'@North Site");
    assert.equal(northCsv[3], "'+Acme, LLC");
    assert.equal(northCsv[4], "'-100 Main, Dallas");
    assert.match(csv.text, /"'\+Acme, LLC"/);
    assert.match(csv.text, /"'=Ana ""Ace"", Jr"/);

    const numberRow = (row) => ({
      regular: Number(row[5]),
      overtime: Number(row[6]),
      total: Number(row[7]),
      days: row.slice(10).map(Number),
    });
    for (const companyName of ["'+Acme, LLC", "Bravo Co"]) {
      const companyProjects = projectTotals.filter((row) => row[3] === companyName).map(numberRow);
      const company = companyTotals.filter((row) => row[3] === companyName).map(numberRow);
      assert.equal(company.length, 1);
      assert.equal(sumBy(companyProjects, "regular"), company[0].regular);
      assert.equal(sumBy(companyProjects, "overtime"), company[0].overtime);
      assert.equal(sumBy(companyProjects, "total"), company[0].total);
      assert.equal(round2(companyProjects.reduce((sum, row) => sum + row.days.reduce((a, b) => a + b, 0), 0)), company[0].total);
    }
    const grand = numberRow(grandTotals[0]);
    const companyNumbers = companyTotals.map(numberRow);
    assert.equal(sumBy(companyNumbers, "regular"), grand.regular);
    assert.equal(sumBy(companyNumbers, "overtime"), grand.overtime);
    assert.equal(sumBy(companyNumbers, "total"), grand.total);
    assert.equal(grand.total, 64);
    assert.equal(round2(grand.days.reduce((sum, hours) => sum + hours, 0)), grand.total);
    assert.equal(grandTotals[0][8], "");
    assert.equal(grandTotals[0][9], "");
    for (const row of [...projectTotals, ...companyTotals, ...grandTotals]) {
      assert.equal(round2(row.slice(10).reduce((sum, value) => sum + Number(value), 0)), Number(row[7]));
    }

    const punchAfter = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(hours), 0) AS h FROM punches").get();
    assert.equal(punchAfter.n, punchBefore.n);
    assert.equal(punchAfter.h, punchBefore.h);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timesheets").get().n, sheetsBefore);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'invoice.csv'").get().n, 1);
    const audit = db.prepare("SELECT actor, target_id FROM admin_audit WHERE action = 'invoice.csv'").get();
    assert.match(audit.actor, /ZZ Office/);
    assert.equal(audit.target_id, weekEnding);
  } finally {
    await harness.close();
  }
});
