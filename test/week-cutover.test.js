process.env.FIELD_ENCRYPTION_KEY = "ab".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { summarizePunches } from "../server/hours.js";
import { invoiceWeek } from "../server/invoice.js";
import { rebucketSaturdayWeeks } from "../server/week-rebucket.js";
import { weekEndingForDate, weekEndingForInstant } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-week-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return {
    db,
    dbPath,
    base: `http://127.0.0.1:${server.address().port}`,
    async close() {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function insertPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(id, employeeId, projectId, clockIn, clockOut, hours);
  return id;
}

function insertSheet(db, { employeeId, projectId, weekEnding, total, approved = false }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO timesheets (
       id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
       date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at, approved_at
     ) VALUES (?, ?, ?, ?, 'Alex Foreman', '', 'Alex Foreman', ?, ?, ?, 0, ?, '[]', ?, ?)`,
  ).run(
    id,
    employeeId,
    projectId,
    weekEnding,
    weekEnding,
    weekEnding,
    total,
    total,
    `${weekEnding}T18:00:00.000Z`,
    approved ? `${weekEnding}T19:00:00.000Z` : null,
  );
  return id;
}

test("Saturday and Friday share a week, and Friday 11:59 PM is not Saturday 12:00 AM", () => {
  assert.equal(weekEndingForDate("2026-12-19"), "2026-12-25");
  assert.equal(weekEndingForDate("2026-12-25"), "2026-12-25");
  assert.equal(weekEndingForInstant(new Date("2026-12-26T05:59:00.000Z")), "2026-12-25");
  assert.equal(weekEndingForInstant(new Date("2026-12-26T06:00:00.000Z")), "2027-01-01");
  assert.equal(weekEndingForDate("2026-12-12"), "2026-12-18");
  assert.equal(weekEndingForDate("2026-12-18"), "2026-12-18");
});

test("overtime splits on the Saturday–Friday boundary", () => {
  const punches = [
    {
      id: "sat",
      project_id: "site",
      clock_in_at: "2026-12-19T14:00:00.000Z",
      clock_out_at: "2026-12-20T06:00:00.000Z",
      hours: 16,
    },
    {
      id: "fri",
      project_id: "site",
      clock_in_at: "2026-12-25T14:00:00.000Z",
      clock_out_at: "2026-12-26T06:00:00.000Z",
      hours: 16,
    },
    {
      id: "next-sat",
      project_id: "site",
      clock_in_at: "2026-12-26T14:00:00.000Z",
      clock_out_at: "2026-12-26T22:00:00.000Z",
      hours: 8,
    },
    {
      id: "prev-fri",
      project_id: "site",
      clock_in_at: "2026-12-18T14:00:00.000Z",
      clock_out_at: "2026-12-18T22:00:00.000Z",
      hours: 8,
    },
  ];
  const week = summarizePunches(punches, "2026-12-25");
  assert.equal(week.weekStart, "2026-12-19");
  assert.equal(week.days[0].day, "Sat");
  assert.equal(week.days[0].date, "2026-12-19");
  assert.equal(week.days.at(-1).day, "Fri");
  assert.equal(week.days.at(-1).date, "2026-12-25");
  assert.equal(week.total, 32);
  assert.equal(week.regular, 32);
  assert.equal(week.overtime, 0);
  assert.equal(week.days.find((day) => day.date === "2026-12-19").hours, 16);
  assert.equal(week.days.find((day) => day.date === "2026-12-25").hours, 16);

  const over = summarizePunches(
    [
      ...punches,
      {
        id: "wed",
        project_id: "site",
        clock_in_at: "2026-12-23T14:00:00.000Z",
        clock_out_at: "2026-12-23T23:00:00.000Z",
        hours: 9,
      },
    ],
    "2026-12-25",
  );
  assert.equal(over.total, 41);
  assert.equal(over.regular, 40);
  assert.equal(over.overtime, 1);

  const previous = summarizePunches(punches, "2026-12-18");
  assert.equal(previous.weekStart, "2026-12-12");
  assert.equal(previous.total, 8);
  assert.equal(previous.days.some((day) => day.date === "2026-12-19"), false);
});

test("Dec 12 cutover keeps each punch in one week and leaves earlier weeks alone", async () => {
  const harness = await start();
  const { db } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "Cutover Site" });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-06T15:00:00.000Z",
      clockOut: "2026-12-06T23:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-11T15:00:00.000Z",
      clockOut: "2026-12-11T23:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-12T15:00:00.000Z",
      clockOut: "2026-12-12T23:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-13T15:00:00.000Z",
      clockOut: "2026-12-13T23:00:00.000Z",
      hours: 8,
    });
    const punches = db.prepare("SELECT * FROM punches").all();
    const before = summarizePunches(punches, "2026-12-06");
    const boundary = summarizePunches(punches, "2026-12-13");
    const next = summarizePunches(punches, "2026-12-18");
    assert.equal(before.weekStart, "2026-11-30");
    assert.equal(before.total, 8);
    assert.equal(boundary.weekStart, "2026-12-07");
    assert.deepEqual(
      boundary.days.map((day) => day.date),
      ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"],
    );
    assert.equal(boundary.total, 8);
    assert.equal(boundary.days.find((day) => day.date === "2026-12-11").hours, 8);
    assert.equal(next.weekStart, "2026-12-12");
    assert.equal(next.total, 16);
    assert.equal(next.days.find((day) => day.date === "2026-12-12").hours, 8);
    assert.equal(next.days.find((day) => day.date === "2026-12-13").hours, 8);
    assert.equal(before.total + boundary.total + next.total, 32);
  } finally {
    await harness.close();
  }
});

test("invoice totals use the Saturday–Friday week", async () => {
  const harness = await start();
  const { db } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "superadmin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "Invoice Site" });
    db.prepare("UPDATE projects SET bill_rate = 40 WHERE id = ?").run(project.id);
    db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, 20, '2026-01-01', '2026-01-01T00:00:00.000Z')",
    ).run(crypto.randomUUID(), worker.id);
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-19T14:00:00.000Z",
      clockOut: "2026-12-19T22:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-25T14:00:00.000Z",
      clockOut: "2026-12-25T22:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-26T14:00:00.000Z",
      clockOut: "2026-12-26T22:00:00.000Z",
      hours: 8,
    });
    const invoice = invoiceWeek(db, { weekEnding: "2026-12-25" }, new Date("2026-12-25T18:00:00.000Z"));
    assert.equal(invoice.weekStart, "2026-12-19");
    assert.equal(invoice.weekEnding, "2026-12-25");
    assert.equal(invoice.grand.total, 16);
    assert.equal(invoice.grand.days[0].date, "2026-12-19");
    assert.equal(invoice.grand.days.at(-1).date, "2026-12-25");
    const next = invoiceWeek(db, { weekEnding: "2027-01-01" }, new Date("2026-12-26T18:00:00.000Z"));
    assert.equal(next.grand.total, 8);
    assert.equal(admin.role, "superadmin");
  } finally {
    await harness.close();
  }
});

test("re-bucketed signed weeks are cleared for re-sign and earlier signatures stay", async () => {
  const harness = await start();
  const { db, dbPath } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "Sign Site" });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-06T15:00:00.000Z",
      clockOut: "2026-12-06T23:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-11T15:00:00.000Z",
      clockOut: "2026-12-11T23:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-13T15:00:00.000Z",
      clockOut: "2026-12-13T23:00:00.000Z",
      hours: 8,
    });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-19T15:00:00.000Z",
      clockOut: "2026-12-19T23:00:00.000Z",
      hours: 8,
    });
    const kept = insertSheet(db, { employeeId: worker.id, projectId: project.id, weekEnding: "2026-12-06", total: 8, approved: true });
    const staleBoundary = insertSheet(db, {
      employeeId: worker.id,
      projectId: project.id,
      weekEnding: "2026-12-13",
      total: 16,
      approved: true,
    });
    const oldCurrent = insertSheet(db, {
      employeeId: worker.id,
      projectId: project.id,
      weekEnding: "2026-12-20",
      total: 8,
      approved: true,
    });

    const reset = rebucketSaturdayWeeks(db, new Date("2026-12-25T18:00:00.000Z"));
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM punches").get().n, 4);
    assert.ok(db.prepare("SELECT approved_at, signature FROM timesheets WHERE id = ?").get(kept).approved_at);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(staleBoundary), undefined);
    assert.equal(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(oldCurrent), undefined);
    assert.ok(
      db.prepare("SELECT 1 AS ok FROM hour_resets WHERE employee_id = ? AND project_id = ? AND week_ending = ?").get(
        worker.id,
        project.id,
        "2026-12-13",
      ),
    );
    assert.ok(
      db.prepare("SELECT 1 AS ok FROM hour_resets WHERE employee_id = ? AND project_id = ? AND week_ending = ?").get(
        worker.id,
        project.id,
        "2026-12-18",
      ),
    );
    assert.ok(
      db.prepare("SELECT 1 AS ok FROM hour_resets WHERE employee_id = ? AND project_id = ? AND week_ending = ?").get(
        worker.id,
        project.id,
        "2026-12-25",
      ),
    );
    assert.ok(reset.some((row) => row.id === staleBoundary && row.approved));
    assert.ok(reset.some((row) => row.id === oldCurrent && row.approved));
  } finally {
    await harness.close();
  }
});

test("a Dec 13 signature stays when that week only has Monday through Friday hours", async () => {
  const harness = await start();
  const { db } = harness;
  try {
    const worker = await createEmployee(db, { username: "crew.two", name: "Crew Two", pin: "246810" });
    const project = createProject(db, { name: "Boundary Site" });
    insertPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: "2026-12-11T15:00:00.000Z",
      clockOut: "2026-12-11T23:00:00.000Z",
      hours: 8,
    });
    const sheet = insertSheet(db, {
      employeeId: worker.id,
      projectId: project.id,
      weekEnding: "2026-12-13",
      total: 8,
      approved: true,
    });
    rebucketSaturdayWeeks(db, new Date("2026-12-25T18:00:00.000Z"));
    const row = db.prepare("SELECT approved_at, signature, total_hours FROM timesheets WHERE id = ?").get(sheet);
    assert.equal(row.total_hours, 8);
    assert.equal(row.signature, "Alex Foreman");
    assert.ok(row.approved_at);
  } finally {
    await harness.close();
  }
});
