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
import { invoiceWeek } from "../server/invoice.js";
import { mailboxJobLabel } from "../server/mailbox.js";
import { rosterPage } from "../server/roster.js";
import { addDays, todayChicago } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-crew-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    dbPath,
    dir,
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
  if (text) data = JSON.parse(text);
  return { response, data, text };
}

function insertPunch(db, { employeeId, projectId, clockIn, hours }) {
  const clockOut = new Date(Date.parse(clockIn) + hours * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.7, -96.8, 15, ?, 'captured', 32.71, -96.81, 20, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours, clockIn, clockOut);
}

function pair(workerId, projectId, hourlyRate, unit = "per hour") {
  return { workerId, projectId, hourlyRate, unit };
}

test("an admin assigns workers to job sites, a worker is refused, and a removal sticks", async () => {
  const harness = await start();
  try {
    const admin = await createEmployee(harness.db, {
      username: "zz.office",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const today = todayChicago();
    const company = createCompany(
      harness.db,
      { name: "ZZ Crew Co", ownerId: admin.id, address: "100 Fake St", city: "Dallas" },
      "test",
    );
    const other = createCompany(
      harness.db,
      { name: "ZZ Other Co", ownerId: admin.id, address: "9 Side Rd", city: "Irving" },
      "test",
    );
    const north = createProject(harness.db, { name: "North Yard", ownerId: admin.id, companyId: company.id });
    const south = createProject(harness.db, { name: "South Yard", ownerId: admin.id, companyId: company.id });
    const po = createProject(harness.db, { name: "PO 4401", ownerId: admin.id, companyId: company.id });
    const closed = createProject(harness.db, { name: "Closed Yard", ownerId: admin.id, companyId: company.id });
    const away = createProject(harness.db, { name: "ZZ Other Yard", ownerId: admin.id, companyId: other.id });
    const makeWorker = (username, name, extra = {}) =>
      createEmployee(harness.db, {
        username,
        name,
        pin: "246810",
        companyId: company.id,
        hourlyRate: 18,
        effectiveDate: today,
        ...extra,
      });
    const ana = await makeWorker("zz.ana", "ZZ Ana");
    const ben = await makeWorker("zz.ben", "ZZ Ben");
    const cam = await makeWorker("zz.cam", "ZZ Cam");
    await makeWorker("zz.dee", "ZZ Dee", { active: false, hourlyRate: 12 });
    harness.db.prepare("UPDATE projects SET active = 0 WHERE id = ?").run(closed.id);

    const adminLogin = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "zz.office", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;
    const workerLogin = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "zz.ana", pin: "246810" },
    });

    const denied = await request(harness.base, `/api/admin/companies/${company.id}/crew`, {
      method: "POST",
      token: workerLogin.data.token,
      body: { assignments: [pair(ben.id, north.id, 22)] },
    });
    assert.equal(denied.response.status, 403);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM worker_site_assignments").get().n, 0);

    const beforeColumns = harness.db
      .prepare("SELECT company_id, assigned_project_id, assigned_foreman FROM employees WHERE id = ?")
      .get(ana.id);

    const saved = await request(harness.base, `/api/admin/companies/${company.id}/crew`, {
      method: "POST",
      token,
      body: {
        assignments: [
          pair(ana.id, north.id, 22.5, "per hour"),
          pair(ana.id, south.id, 30, "per day"),
          pair(ben.id, north.id, 22.5),
          pair(ben.id, south.id, null),
          pair(cam.id, north.id, 19),
          pair(cam.id, south.id, 19),
        ],
      },
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.data.workerCount, 3);
    assert.equal(saved.data.crew.bySite.length, 2);
    const northCrew = saved.data.crew.bySite.find((site) => site.projectId === north.id);
    const southCrew = saved.data.crew.bySite.find((site) => site.projectId === south.id);
    assert.equal(northCrew.workers.length, 3);
    assert.equal(southCrew.workers.length, 3);
    const poSite = saved.data.crew.sites.find((site) => site.id === po.id);
    assert.ok(poSite);
    assert.equal(poSite.label.includes("PO"), false);
    assert.equal(poSite.label, "ZZ Crew Co, 100 Fake St, Dallas");
    assert.equal(northCrew.label.includes("PO"), false);
    assert.equal(northCrew.label.includes("ZZ Crew Co"), true);
    assert.equal(northCrew.label.includes("100 Fake St"), true);
    assert.equal(southCrew.label.includes("South Yard"), true);
    const anaNorth = northCrew.workers.find((worker) => worker.id === ana.id);
    const anaSouth = southCrew.workers.find((worker) => worker.id === ana.id);
    const benSouth = southCrew.workers.find((worker) => worker.id === ben.id);
    assert.equal(anaNorth.rateText, "$22.50 per hour");
    assert.equal(anaNorth.usesDefault, false);
    assert.equal(anaSouth.rateText, "$30.00 per day");
    assert.equal(benSouth.usesDefault, true);
    assert.equal(benSouth.rateText, "$18.00 per hour");

    const columns = harness.db
      .prepare("SELECT company_id, assigned_project_id, assigned_foreman FROM employees WHERE id = ?")
      .get(ana.id);
    assert.deepEqual(columns, beforeColumns);

    const listed = await request(harness.base, "/api/admin/companies?scope=all", { token });
    const card = listed.data.companies.find((item) => item.id === company.id);
    assert.equal(card.workerCount, 3);
    const rosterNow = await request(harness.base, "/api/admin/roster", { token });
    assert.equal(rosterNow.data.workers.find((worker) => worker.name === "ZZ Dee").active, false);
    const anaRoster = rosterNow.data.workers.find((worker) => worker.id === ana.id);
    assert.equal(anaRoster.available, false);
    const idle = await makeWorker("zz.idle", "ZZ Idle");
    const afterIdle = await request(harness.base, "/api/admin/roster", { token });
    const idleRow = afterIdle.data.workers.find((worker) => worker.id === idle.id);
    assert.equal(idleRow.available, true);

    const otherSite = await request(harness.base, `/api/admin/companies/${other.id}/crew`, {
      method: "POST",
      token,
      body: { assignments: [pair(ana.id, away.id, 21)] },
    });
    assert.equal(otherSite.response.status, 200);
    assert.equal(
      harness.db.prepare("SELECT COUNT(*) AS n FROM worker_site_assignments WHERE employee_id = ?").get(ana.id).n,
      3,
    );

    const wrongSite = await request(harness.base, `/api/admin/companies/${company.id}/crew`, {
      method: "POST",
      token,
      body: { assignments: [pair(ana.id, away.id, 21)] },
    });
    assert.equal(wrongSite.response.status, 400);
    const inactiveSite = await request(harness.base, `/api/admin/companies/${company.id}/crew`, {
      method: "POST",
      token,
      body: { assignments: [pair(ana.id, closed.id, 21)] },
    });
    assert.equal(inactiveSite.response.status, 400);
    const deactivated = await request(harness.base, `/api/admin/companies/${company.id}/crew`, {
      method: "POST",
      token,
      body: {
        assignments: [
          pair(
            harness.db.prepare("SELECT id FROM employees WHERE username = 'zz.dee'").get().id,
            north.id,
            21,
          ),
        ],
      },
    });
    assert.equal(deactivated.response.status, 400);

    const oldRate = harness.db
      .prepare(
        `SELECT id, hourly_rate, effective_date FROM project_pay_rates
         WHERE employee_id = ? AND project_id = ?`,
      )
      .get(ana.id, north.id);
    assert.equal(oldRate.hourly_rate, 22.5);
    assert.equal(oldRate.effective_date, today);
    harness.db.prepare("UPDATE project_pay_rates SET effective_date = ? WHERE id = ?").run(addDays(today, -10), oldRate.id);
    const raised = await request(harness.base, `/api/admin/companies/${company.id}/crew`, {
      method: "POST",
      token,
      body: { assignments: [pair(ana.id, north.id, 24, "per hour")] },
    });
    assert.equal(raised.response.status, 200);
    const history = harness.db
      .prepare(
        `SELECT hourly_rate, effective_date FROM project_pay_rates
         WHERE employee_id = ? AND project_id = ?
         ORDER BY effective_date, created_at`,
      )
      .all(ana.id, north.id);
    assert.equal(history.length, 2);
    assert.equal(history[0].hourly_rate, 22.5);
    assert.equal(history[0].effective_date, addDays(today, -10));
    assert.equal(history[1].hourly_rate, 24);
    assert.equal(history[1].effective_date, today);
    const shown = raised.data.crew.bySite
      .find((site) => site.projectId === north.id)
      .workers.find((worker) => worker.id === ana.id);
    assert.equal(shown.rateText, "$24.00 per hour");

    const removed = await request(harness.base, `/api/admin/companies/${company.id}/crew/remove`, {
      method: "POST",
      token,
      body: { workerId: cam.id, projectId: south.id },
    });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.data.crew.bySite.find((site) => site.projectId === south.id).workers.some((worker) => worker.id === cam.id), false);
    assert.equal(removed.data.crew.bySite.find((site) => site.projectId === north.id).workers.some((worker) => worker.id === cam.id), true);
    assert.equal(removed.data.workerCount, 3);
    const ratesLeft = harness.db
      .prepare("SELECT COUNT(*) AS n FROM project_pay_rates WHERE employee_id = ? AND project_id = ?")
      .get(cam.id, south.id).n;
    assert.equal(ratesLeft, 1);

    const roster = await request(harness.base, "/api/admin/roster", { token });
    const anaListed = roster.data.workers.find((worker) => worker.id === ana.id);
    assert.equal(anaListed.companyId, company.id);
    assert.equal(anaListed.projectId, null);
    assert.equal(anaListed.available, false);
    assert.equal(anaListed.sites.length, 3);
    assert.equal(anaListed.sites.some((site) => site.label.includes("North Yard")), true);
    assert.equal(anaListed.sites.some((site) => site.projectId === away.id), true);
    const poLabel = mailboxJobLabel({
      name: "PO 4401",
      companyName: "ZZ Crew Co",
      companyAddress: "100 Fake St",
      companyCity: "Dallas",
    });
    assert.equal(poLabel.includes("PO"), false);
    assert.equal(poLabel, "ZZ Crew Co, 100 Fake St, Dallas");
  } finally {
    await harness.close();
  }
});

test("an existing single job site becomes a crew assignment and the old columns stay", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-crew-migrate-"));
  const dbPath = path.join(dir, "app.sqlite");
  const first = openDatabase(dbPath);
  const admin = await createEmployee(first, {
    username: "zz.office",
    name: "ZZ Office",
    pin: "correct-horse",
    role: "admin",
  });
  const company = createCompany(
    first,
    { name: "ZZ Legacy Co", ownerId: admin.id, address: "100 Fake St", city: "Dallas" },
    "test",
  );
  const yard = createProject(first, { name: "ZZ Legacy Yard", ownerId: admin.id, companyId: company.id });
  const worker = await createEmployee(first, {
    username: "zz.legacy",
    name: "ZZ Legacy",
    pin: "246810",
    companyId: company.id,
  });
  first.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
    yard.id,
    "ZZ Foreman",
    worker.id,
  );
  assert.equal(first.prepare("SELECT COUNT(*) AS n FROM worker_site_assignments").get().n, 0);
  first.close();

  const db = openDatabase(dbPath);
  try {
    const row = db
      .prepare("SELECT employee_id, project_id FROM worker_site_assignments WHERE employee_id = ?")
      .get(worker.id);
    assert.equal(row.project_id, yard.id);
    const kept = db
      .prepare("SELECT company_id, assigned_project_id, assigned_foreman FROM employees WHERE id = ?")
      .get(worker.id);
    assert.equal(kept.company_id, company.id);
    assert.equal(kept.assigned_project_id, yard.id);
    assert.equal(kept.assigned_foreman, "ZZ Foreman");
    const roster = rosterPage(db);
    const listed = roster.workers.find((item) => item.id === worker.id);
    assert.equal(listed.projectId, yard.id);
    assert.equal(listed.companyName, "ZZ Legacy Co");
    assert.equal(listed.siteLabel, "ZZ Legacy Co, 100 Fake St, Dallas — ZZ Legacy Yard");
    assert.equal(listed.available, false);
    assert.equal(listed.sites.length, 1);
    assert.equal(listed.sites[0].projectId, yard.id);

    db.prepare("DELETE FROM worker_site_assignments WHERE employee_id = ? AND project_id = ?").run(worker.id, yard.id);
    db.prepare(
      "INSERT INTO worker_site_removals (employee_id, project_id, removed_at) VALUES (?, ?, ?)",
    ).run(worker.id, yard.id, new Date().toISOString());
  } finally {
    db.close();
  }

  const again = openDatabase(dbPath);
  try {
    assert.equal(again.prepare("SELECT COUNT(*) AS n FROM worker_site_assignments WHERE employee_id = ?").get(worker.id).n, 0);
    assert.equal(again.prepare("SELECT assigned_project_id FROM employees WHERE id = ?").get(worker.id).assigned_project_id, yard.id);
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a project rate overrides that site only, keeps history, and uses the Sunday in effect", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-crew-rate-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  try {
    const admin = await createEmployee(db, {
      username: "zz.office",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "zz.ana", name: "ZZ Ana", pin: "246810" });
    const company = createCompany(
      db,
      { name: "ZZ Rate Co", ownerId: admin.id, address: "100 Fake St", city: "Dallas" },
      "test",
    );
    db.prepare("UPDATE companies SET bill_rate = 50 WHERE id = ?").run(company.id);
    const north = createProject(db, { name: "North Yard", ownerId: admin.id, companyId: company.id });
    const south = createProject(db, { name: "South Yard", ownerId: admin.id, companyId: company.id });
    const weekEnding = "2026-12-13";
    db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run("default-rate", worker.id, 20, "2020-01-01", "2020-01-01T00:00:00.000Z");
    const insertOverride = (id, projectId, rate, day) => {
      db.prepare(
        `INSERT INTO project_pay_rates (
           id, employee_id, project_id, hourly_rate, unit_label, effective_date, created_at
         ) VALUES (?, ?, ?, ?, 'per hour', ?, ?)`,
      ).run(id, worker.id, projectId, rate, day, `${day}T15:00:00.000Z`);
    };
    insertPunch(db, { employeeId: worker.id, projectId: north.id, clockIn: "2026-12-07T15:00:00.000Z", hours: 8 });
    insertPunch(db, { employeeId: worker.id, projectId: south.id, clockIn: "2026-12-08T15:00:00.000Z", hours: 8 });

    insertOverride("future", north.id, 30, "2026-12-14");
    const beforeSunday = invoiceWeek(db, { weekEnding });
    const line = (payload, projectId) =>
      payload.companies
        .flatMap((item) => item.projects)
        .find((project) => project.projectId === projectId)
        .workers.find((person) => person.employeeId === worker.id);
    assert.equal(line(beforeSunday, north.id).payRate, 20);
    assert.equal(line(beforeSunday, south.id).payRate, 20);
    assert.equal(line(beforeSunday, north.id).pay, 160);
    assert.equal(line(beforeSunday, north.id).margin, 240);

    insertOverride("midweek", north.id, 30, "2026-12-09");
    const midweek = invoiceWeek(db, { weekEnding });
    assert.equal(line(midweek, north.id).payRate, 30);
    assert.equal(line(midweek, north.id).pay, 240);
    assert.equal(line(midweek, north.id).margin, 160);
    assert.equal(line(midweek, south.id).payRate, 20);
    assert.equal(line(midweek, south.id).pay, 160);

    insertOverride("sunday", north.id, 40, weekEnding);
    const onSunday = invoiceWeek(db, { weekEnding });
    assert.equal(line(onSunday, north.id).payRate, 40);
    assert.equal(line(onSunday, south.id).payRate, 20);
    const history = db
      .prepare(
        `SELECT id, hourly_rate, effective_date FROM project_pay_rates
         WHERE employee_id = ? AND project_id = ?
         ORDER BY effective_date, id`,
      )
      .all(worker.id, north.id);
    assert.deepEqual(
      history.map((row) => [row.id, row.hourly_rate, row.effective_date]),
      [
        ["midweek", 30, "2026-12-09"],
        ["sunday", 40, weekEnding],
        ["future", 30, "2026-12-14"],
      ],
    );

    insertOverride("cleared", north.id, null, "2026-12-13");
    db.prepare("UPDATE project_pay_rates SET created_at = ? WHERE id = 'cleared'").run("2026-12-13T18:00:00.000Z");
    const cleared = db
      .prepare("SELECT hourly_rate, effective_date FROM project_pay_rates WHERE id = 'midweek'")
      .get();
    assert.equal(cleared.hourly_rate, 30);
    assert.equal(cleared.effective_date, "2026-12-09");
    const backToDefault = invoiceWeek(db, { weekEnding });
    assert.equal(line(backToDefault, north.id).payRate, 20);
    assert.equal(line(backToDefault, south.id).payRate, 20);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
