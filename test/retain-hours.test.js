import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

const repoRoot = path.resolve(".");

function cli(dbPath, args) {
  return execFileSync(process.execPath, ["server/cli.js", ...args], {
    cwd: repoRoot,
    env: { ...process.env, DB_PATH: dbPath },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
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
  const data = await response.json();
  return { response, data };
}

test("retiring a worker or job site keeps punches and signed timesheets", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-keep-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const worker = await createEmployee(db, { username: "test.hours", name: "Test Hours", pin: "246810" });
    await createEmployee(db, { username: "test.other", name: "Test Other", pin: "135790" });
    await createEmployee(db, {
      username: "test.admin",
      name: "Test Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const project = createProject(db, { name: "TEST Yard" });
    const clockIn = "2026-12-09T14:00:00.000Z";
    const clockOut = "2026-12-09T20:30:00.000Z";
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 6.5, 'no_location', 'no_location')`,
    ).run(crypto.randomUUID(), worker.id, project.id, clockIn, clockOut);
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
       ) VALUES (?, ?, ?, '2026-12-13', 'Alex Foreman', '', 'Alex Foreman', '2026-12-13', '2026-12-13', 6.5, 0, 6.5, '[]', ?)`,
    ).run(crypto.randomUUID(), worker.id, project.id, clockOut);

    const retiredWorker = cli(dbPath, ["delete-employee", "--username", "test.hours"]);
    const retiredProject = cli(dbPath, ["delete-project", "--name", "TEST Yard"]);
    assert.match(retiredWorker, /Hours and timesheets were kept/);
    assert.match(retiredProject, /Hours and timesheets were kept/);

    const punch = db.prepare("SELECT hours, clock_out_at FROM punches WHERE employee_id = ?").get(worker.id);
    assert.equal(punch.hours, 6.5);
    assert.equal(punch.clock_out_at, clockOut);
    const sheet = db.prepare("SELECT total_hours, regular_hours, overtime_hours, signature FROM timesheets WHERE employee_id = ?").get(worker.id);
    assert.equal(sheet.total_hours, 6.5);
    assert.equal(sheet.regular_hours, 6.5);
    assert.equal(sheet.overtime_hours, 0);
    assert.equal(sheet.signature, "Alex Foreman");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM punches").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timesheets").get().n, 1);
    assert.equal(db.prepare("SELECT active FROM employees WHERE id = ?").get(worker.id).active, 0);
    assert.equal(db.prepare("SELECT active FROM projects WHERE id = ?").get(project.id).active, 0);

    const actions = db.prepare("SELECT action, actor FROM admin_audit ORDER BY id").all();
    assert.ok(actions.some((row) => row.action === "employee.deactivate" && row.actor === "cli"));
    assert.ok(actions.some((row) => row.action === "project.deactivate" && row.actor === "cli"));

    const other = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.other", pin: "135790" },
    });
    const projects = await request(base, "/api/projects", { token: other.data.token });
    assert.equal(projects.response.status, 200);
    assert.equal(projects.data.projects.some((row) => row.name === "TEST Yard"), false);

    const admin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "test.admin", pin: "correct-horse" },
    });
    const review = await request(base, "/api/admin/week?weekEnding=2026-12-13", { token: admin.data.token });
    assert.equal(review.response.status, 200);
    const person = review.data.employees.find((row) => row.name === "Test Hours");
    assert.equal(person.total, 6.5);
    assert.equal(person.projects[0].projectName, "TEST Yard");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
