process.env.FIELD_ENCRYPTION_KEY = "ab".repeat(32);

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
import { grossMargin, invoiceWeek, payLine, priceLine } from "../server/invoice.js";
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

test("pay uses the same cent rounding, and gross margin flags under 25%", () => {
  const paid = payLine(1, 1, 10.01);
  assert.equal(paid.overtimeRate, 15.02);
  assert.equal(paid.regularAmount, 10.01);
  assert.equal(paid.overtimeAmount, 15.02);
  assert.equal(paid.pay, 25.03);

  const ot = payLine(40, 6.5, 30);
  const billed = priceLine(40, 6.5, 45);
  assert.equal(ot.pay, 1492.5);
  assert.equal(billed.lineTotal, 2238.75);
  const healthy = grossMargin(billed.lineTotal, ot.pay);
  assert.equal(healthy.margin, 746.25);
  assert.equal(healthy.marginPercent, 33.3);
  assert.equal(healthy.belowTarget, false);

  const low = grossMargin(priceLine(40, 0, 45).lineTotal, payLine(40, 0, 36).pay);
  assert.equal(low.margin, 360);
  assert.equal(low.marginPercent, 20);
  assert.equal(low.belowTarget, true);
  assert.equal(grossMargin(100, 75).marginPercent, 25);
  assert.equal(grossMargin(100, 75).belowTarget, false);
  assert.deepEqual(grossMargin(null, 30), { margin: null, marginPercent: null, belowTarget: false });
  assert.deepEqual(grossMargin(45, null), { margin: null, marginPercent: null, belowTarget: false });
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
      role: "superadmin",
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
    assert.equal(anaNorth.pay, 675);
    assert.equal(anaNorth.margin, 825);
    assert.equal(anaNorth.marginPercent, 55);
    assert.equal(anaNorth.belowTarget, false);
    assert.equal(anaSouth.pay, 562.5);
    assert.equal(anaSouth.margin, 1437.5);
    assert.equal(anaSouth.marginPercent, 71.9);
    assert.equal(anaSouth.belowTarget, false);
    assert.equal(benNorth.payRate, null);
    assert.equal(benNorth.pay, null);
    assert.equal(benNorth.lineTotal, 400);
    assert.equal(benNorth.margin, null);
    assert.equal(benNorth.belowTarget, false);
    assert.equal(benYard.billRate, null);
    assert.equal(benYard.pay, null);
    assert.equal(benYard.lineTotal, null);
    assert.equal(benYard.margin, null);
    const acmeRow = payload.companies.find((company) => company.companyId === acme.id);
    const bravoRow = payload.companies.find((company) => company.companyId === bravo.id);
    assert.equal(acmeRow.pay, 675);
    assert.equal(acmeRow.billed, 1900);
    assert.equal(acmeRow.margin, 825);
    assert.equal(acmeRow.marginPercent, 55);
    assert.equal(acmeRow.belowTarget, false);
    assert.equal(acmeRow.excludedCount, 1);
    assert.equal(bravoRow.pay, 562.5);
    assert.equal(bravoRow.billed, 2320);
    assert.equal(bravoRow.margin, 1437.5);
    assert.equal(bravoRow.marginPercent, 71.9);
    assert.equal(bravoRow.excludedCount, 2);
    assert.equal(payload.grand.pay, 1237.5);
    assert.equal(payload.grand.billed, 4220);
    assert.equal(payload.grand.margin, 2262.5);
    assert.equal(payload.grand.marginPercent, 64.6);
    assert.equal(payload.grand.belowTarget, false);
    assert.equal(payload.grand.excludedCount, 3);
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
    const moneyAt = 10 + payload.grand.days.length;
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
    assert.deepEqual(headers.slice(10, moneyAt), payload.grand.days.map((day) => day.label));
    assert.deepEqual(headers.slice(moneyAt), ["Pay", "Billed", "Gross margin", "Gross margin %"]);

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
    assert.equal(anaCsv[moneyAt], "562.5");
    assert.equal(anaCsv[moneyAt + 1], "2000");
    assert.equal(anaCsv[moneyAt + 2], "1437.5");
    assert.equal(anaCsv[moneyAt + 3], "71.9");
    const benYardCsv = details.find((row) => row[1] === "Ben Bee" && row[2] === "Yard");
    assert.equal(benYardCsv[8], "");
    assert.equal(benYardCsv[9], "");
    assert.equal(benYardCsv[moneyAt], "");
    assert.equal(benYardCsv[moneyAt + 1], "");
    assert.equal(benYardCsv[moneyAt + 2], "");
    assert.equal(benYardCsv[moneyAt + 3], "");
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
      days: row.slice(10, moneyAt).map(Number),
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
    assert.equal(grandTotals[0][moneyAt], "1237.5");
    assert.equal(grandTotals[0][moneyAt + 1], "4220");
    assert.equal(grandTotals[0][moneyAt + 2], "2262.5");
    assert.equal(grandTotals[0][moneyAt + 3], "64.6");
    for (const row of [...projectTotals, ...companyTotals, ...grandTotals]) {
      assert.equal(round2(row.slice(10, moneyAt).reduce((sum, value) => sum + Number(value), 0)), Number(row[7]));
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

const MONEY_KEY = /^(pay|payrate|pay_rate|margin|marginpercent|belowtarget|billrate|bill_rate|linetotal|hourlyrate|hourly_rate|grossmargin|billed)$/i;

function assertNoMoneyFields(value, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoMoneyFields(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assert.equal(MONEY_KEY.test(key), false, `${path}.${key}`);
    assertNoMoneyFields(child, `${path}.${key}`);
  }
}

test("week-ending pay rate, missing rates, below-target totals, and portal payloads omit pay", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const weekEnding = "2026-12-20";
    const monday = weekStartMonday(weekEnding);
    assert.equal(monday, "2026-12-14");
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "superadmin",
    });
    const sam = await createEmployee(db, { username: "sam.rios", name: "Sam Rios", pin: "246810" });
    const pat = await createEmployee(db, { username: "pat.vega", name: "Pat Vega", pin: "135790" });
    const casey = await createEmployee(db, { username: "casey.dunn", name: "Casey Dunn", pin: "135791" });
    const lou = await createEmployee(db, { username: "lou.kim", name: "Lou Kim", pin: "135792" });
    const demo = createCompany(db, { name: "ZZ Demo Mechanical", ownerId: admin.id, city: "Dallas" }, "test");
    const low = createCompany(db, { name: "Low Margin Jobs", ownerId: admin.id, city: "Dallas" }, "test");
    const site = createProject(db, { name: "Boiler room", companyId: demo.id });
    const yard = createProject(db, { name: "Small job", companyId: low.id });
    db.prepare("UPDATE companies SET bill_rate = ? WHERE id = ?").run(45, demo.id);
    db.prepare("UPDATE companies SET bill_rate = ? WHERE id = ?").run(45, low.id);
    const rate = db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    rate.run(crypto.randomUUID(), sam.id, 20, "2026-12-01", "2026-12-01T00:00:00.000Z");
    rate.run(crypto.randomUUID(), sam.id, 30, "2026-12-18", "2026-12-18T15:00:00.000Z");
    rate.run(crypto.randomUUID(), sam.id, 99, "2026-12-21", "2026-12-21T00:00:00.000Z");
    rate.run(crypto.randomUUID(), pat.id, 36, "2026-01-01", "2026-01-01T00:00:00.000Z");
    rate.run(crypto.randomUUID(), lou.id, 40, "2026-01-01", "2026-01-01T00:00:00.000Z");
    rate.run(crypto.randomUUID(), casey.id, 50, "2026-12-21", "2026-12-21T00:00:00.000Z");

    const shift = (employeeId, projectId, day, hours, hourUtc) => {
      insertPunch(db, {
        employeeId,
        projectId,
        clockIn: at(monday, day, hourUtc),
        clockOut: at(monday, day, hourUtc + Math.floor(hours), Math.round((hours % 1) * 60)),
        hours,
      });
    };
    for (const day of [0, 1, 2, 3]) shift(sam.id, site.id, day, 10, 13);
    shift(sam.id, site.id, 4, 6.5, 13);
    for (const day of [0, 1, 2, 3, 4]) shift(pat.id, site.id, day, 8, 14);
    shift(casey.id, site.id, 0, 8, 12);
    shift(lou.id, yard.id, 0, 8, 13);

    const frozenNow = new Date("2026-12-16T18:00:00.000Z");
    const frozen = invoiceWeek(db, { weekEnding }, frozenNow);
    const frozenSam = frozen.companies
      .flatMap((company) => company.projects)
      .flatMap((project) => project.workers)
      .find((worker) => worker.employeeId === sam.id);
    assert.equal(frozenSam.payRate, 30);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const preview = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token: adminToken });
    assert.equal(preview.response.status, 200);
    const workers = preview.data.companies.flatMap((company) => company.projects).flatMap((project) => project.workers);
    const samLine = workers.find((worker) => worker.employeeId === sam.id);
    const patLine = workers.find((worker) => worker.employeeId === pat.id);
    const caseyLine = workers.find((worker) => worker.employeeId === casey.id);
    const louLine = workers.find((worker) => worker.employeeId === lou.id);
    assert.equal(samLine.regular, 40);
    assert.equal(samLine.overtime, 6.5);
    assert.equal(samLine.payRate, 30);
    assert.equal(samLine.pay, 1492.5);
    assert.equal(samLine.lineTotal, 2238.75);
    assert.equal(samLine.margin, 746.25);
    assert.equal(samLine.marginPercent, 33.3);
    assert.equal(samLine.belowTarget, false);
    assert.equal(patLine.payRate, 36);
    assert.equal(patLine.pay, 1440);
    assert.equal(patLine.lineTotal, 1800);
    assert.equal(patLine.margin, 360);
    assert.equal(patLine.marginPercent, 20);
    assert.equal(patLine.belowTarget, true);
    assert.equal(caseyLine.payRate, null);
    assert.equal(caseyLine.pay, null);
    assert.equal(caseyLine.lineTotal, 360);
    assert.equal(caseyLine.margin, null);
    assert.equal(caseyLine.marginPercent, null);
    assert.equal(caseyLine.belowTarget, false);
    assert.equal(louLine.belowTarget, true);
    assert.equal(louLine.marginPercent, 11.1);

    const demoRow = preview.data.companies.find((company) => company.companyId === demo.id);
    const lowRow = preview.data.companies.find((company) => company.companyId === low.id);
    assert.equal(demoRow.pay, 2932.5);
    assert.equal(demoRow.billed, 4398.75);
    assert.equal(demoRow.margin, 1106.25);
    assert.equal(demoRow.marginPercent, 27.4);
    assert.equal(demoRow.belowTarget, false);
    assert.equal(demoRow.excludedCount, 1);
    assert.equal(lowRow.pay, 320);
    assert.equal(lowRow.billed, 360);
    assert.equal(lowRow.margin, 40);
    assert.equal(lowRow.marginPercent, 11.1);
    assert.equal(lowRow.belowTarget, true);
    assert.equal(lowRow.excludedCount, 0);
    assert.equal(preview.data.grand.pay, 3252.5);
    assert.equal(preview.data.grand.billed, 4758.75);
    assert.equal(preview.data.grand.margin, 1146.25);
    assert.equal(preview.data.grand.marginPercent, 26.1);
    assert.equal(preview.data.grand.belowTarget, false);
    assert.equal(preview.data.grand.excludedCount, 1);

    const csv = await request(base, `/api/admin/invoice.csv?weekEnding=${weekEnding}`, { token: adminToken });
    const table = parseCsv(csv.text);
    const headers = table[0];
    const moneyAt = headers.indexOf("Pay");
    const payRateAt = headers.indexOf("Pay rate");
    const billRateAt = headers.indexOf("Bill rate");
    assert.deepEqual(headers.slice(moneyAt), ["Pay", "Billed", "Gross margin", "Gross margin %"]);
    assert.ok(payRateAt >= 0 && payRateAt < moneyAt);
    assert.ok(billRateAt >= 0 && billRateAt < moneyAt);
    const patCsv = table.find((row) => row[1] === "Pat Vega");
    assert.equal(patCsv[payRateAt], "36");
    assert.equal(patCsv[billRateAt], "45");
    assert.equal(patCsv[moneyAt], "1440");
    assert.equal(patCsv[moneyAt + 1], "1800");
    assert.equal(patCsv[moneyAt + 2], "360");
    assert.equal(patCsv[moneyAt + 3], "20.0");
    const caseyCsv = table.find((row) => row[1] === "Casey Dunn");
    assert.equal(caseyCsv[payRateAt], "");
    assert.equal(caseyCsv[moneyAt], "");
    assert.equal(caseyCsv[moneyAt + 1], "360");
    assert.equal(caseyCsv[moneyAt + 2], "");
    assert.equal(caseyCsv[moneyAt + 3], "");
    const demoTotal = table.find((row) => row[1] === "Company total" && row[3] === "ZZ Demo Mechanical");
    assert.equal(demoTotal[moneyAt], "2932.5");
    assert.equal(demoTotal[moneyAt + 1], "4398.75");
    assert.equal(demoTotal[moneyAt + 2], "1106.25");
    assert.equal(demoTotal[moneyAt + 3], "27.4");
    const lowTotal = table.find((row) => row[1] === "Company total" && row[3] === "Low Margin Jobs");
    assert.equal(lowTotal[moneyAt + 3], "11.1");

    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      site.id,
      "Luis Mora",
      pat.id,
    );
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
       ) VALUES (?, ?, ?, ?, 'Luis Mora', '', 'Pat Vega', ?, ?, 40, 0, 40, '{}', ?)`,
    ).run(crypto.randomUUID(), pat.id, site.id, weekEnding, weekEnding, weekEnding, `${weekEnding}T18:00:00.000Z`);
    await request(base, `/api/admin/companies/${demo.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "246811", active: true },
    });
    await request(base, `/api/admin/companies/${demo.id}/foremen`, {
      method: "POST",
      token: adminToken,
      body: { name: "Luis Mora", pin: "222333" },
    });
    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "246811" },
    });
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(companyLogin.response.status, 200);
    assert.equal(foremanLogin.response.status, 200);
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "pat.vega", pin: "135790" },
    });
    for (const token of [companyLogin.data.token, foremanLogin.data.token]) {
      const blocked = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token });
      assert.equal(blocked.response.status, 401);
      const queue = await request(base, "/api/portal/timesheets", { token });
      assert.equal(queue.response.status, 200);
      assert.equal(queue.data.timesheets.length, 1);
      assert.equal(queue.data.timesheets[0].workerName, "Pat Vega");
      assertNoMoneyFields(queue.data);
      assert.equal(queue.text.includes("payRate"), false);
      assert.equal(queue.text.includes("\"pay\""), false);
      assert.equal(queue.text.includes("margin"), false);
      assert.equal(queue.text.includes("36.00"), false);
    }
    const week = await request(base, "/api/week", { token: crewLogin.data.token });
    assert.equal(week.response.status, 200);
    assertNoMoneyFields(week.data);
    assert.equal(week.text.includes("payRate"), false);
    assert.equal(week.text.includes("\"pay\""), false);
    assert.equal(week.text.includes("margin"), false);
  } finally {
    await harness.close();
  }
});
