import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject, deactivateEmployee, setWorkerAssignment } from "../server/accounts.js";
import { createAgentToken } from "../server/agent.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";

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
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { response, data };
}

function insertPasskey(db, employeeId) {
  db.prepare(
    `INSERT INTO passkeys (
       id, employee_id, credential_id, public_key, sign_count, device_label, transports, created_at
     ) VALUES (?, ?, ?, ?, 0, 'ZZ Phone', '[]', ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    crypto.randomBytes(16),
    crypto.randomBytes(32),
    new Date().toISOString(),
  );
}

function retirement(db, employeeId) {
  const employee = db.prepare("SELECT active, deactivated_at FROM employees WHERE id = ?").get(employeeId);
  const session = db
    .prepare("SELECT revoked_at FROM sessions WHERE employee_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(employeeId);
  const passkey = db.prepare("SELECT revoked_at FROM passkeys WHERE employee_id = ?").get(employeeId);
  return {
    active: employee.active,
    deactivated: Boolean(employee.deactivated_at),
    sessionRevoked: Boolean(session?.revoked_at),
    passkeyRevoked: passkey?.revoked_at ?? null,
  };
}

test("an admin button deactivates a worker and a job site", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-deactivate-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const admin = await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const retired = await createEmployee(db, {
      username: "zz.retired",
      name: "ZZ Retired",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "zz.worker", name: "ZZ Worker", pin: "246810" });
    const crew = await createEmployee(db, { username: "zz.crew", name: "ZZ Crew", pin: "135790" });
    const twin = await createEmployee(db, { username: "zz.cli.worker", name: "ZZ Cli Worker", pin: "135791" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id }, "test");
    const yard = createProject(db, { name: "ZZ Yard", ownerId: admin.id, companyId: company.id });
    const other = createProject(db, { name: "ZZ Other Yard", ownerId: admin.id, companyId: company.id });
    setWorkerAssignment(db, worker.id, { projectId: yard.id, foreman: "ZZ Foreman", inHouseForeman: false }, "test");
    setWorkerAssignment(db, crew.id, { projectId: other.id, foreman: "ZZ Foreman", inHouseForeman: false }, "test");
    assignProject(db, yard.id, company.id, "test");
    const historyPunch = crypto.randomUUID();
    const historySheet = crypto.randomUUID();
    const clockIn = "2026-12-09T14:00:00.000Z";
    const clockOut = "2026-12-09T20:30:00.000Z";
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 6.5, 'no_location', 'no_location')`,
    ).run(historyPunch, worker.id, yard.id, clockIn, clockOut);
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
       ) VALUES (?, ?, ?, '2026-12-13', 'ZZ Foreman', '', 'ZZ Foreman', '2026-12-13', '2026-12-13', 6.5, 0, 6.5, '[]', ?)`,
    ).run(historySheet, worker.id, yard.id, clockOut);
    insertPasskey(db, worker.id);
    insertPasskey(db, twin.id);
    const retiredKey = createAgentToken(db, "ZZ Retired Key", { createdBy: retired.id });
    deactivateEmployee(db, "zz.retired", "test");
    await setCompanyPortal(db, company.id, { username: "zz.portal", pin: "135792", active: true }, "test");
    await addCompanyForeman(db, company.id, { name: "ZZ Foreman", pin: "222333" }, "test");

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    const adminToken = adminLogin.data.token;
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.crew", pin: "135790" },
    });
    const twinLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.cli.worker", pin: "135791" },
    });
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker", pin: "246810" },
    });
    assert.equal(workerLogin.response.status, 200);
    const workerToken = workerLogin.data.token;
    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "135792" },
    });
    assert.equal(portal.response.status, 200);
    const foreman = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "222333" },
    });
    assert.equal(foreman.response.status, 200);

    const beforeSites = await request(base, "/api/projects", { token: workerToken });
    assert.equal(beforeSites.response.status, 200);
    assert.equal(beforeSites.data.projects.some((row) => row.id === yard.id), true);
    const clocked = await request(base, "/api/clock", {
      method: "POST",
      token: workerToken,
      body: { action: "in", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(clocked.response.status, 200, clocked.data?.error);
    const clockedOut = await request(base, "/api/clock", {
      method: "POST",
      token: workerToken,
      body: { action: "out", location: { status: "no_location", reason: "GPS off" } },
    });
    assert.equal(clockedOut.response.status, 200, clockedOut.data?.error);

    const workerPaths = [
      `/api/admin/employees/${worker.id}/deactivate`,
      `/api/admin/employees/${worker.id}/reactivate`,
      `/api/admin/projects/${yard.id}/deactivate`,
    ];
    for (const [who, token] of [
      ["crew", crewLogin.data.token],
      ["portal", portal.data.token],
      ["foreman", foreman.data.token],
    ]) {
      for (const urlPath of workerPaths) {
        const denied = await request(base, urlPath, { method: "POST", token, body: {} });
        assert.equal(denied.response.status, 403, `${who} ${urlPath}`);
        assert.equal(denied.data.error, "Administrator login required.");
      }
    }
    const anon = await request(base, workerPaths[0], { method: "POST", body: {} });
    assert.equal(anon.response.status, 401);
    const deadKey = await request(base, workerPaths[0], {
      method: "POST",
      token: retiredKey.token,
      body: {},
    });
    assert.equal(deadKey.response.status, 401);
    assert.equal(db.prepare("SELECT revoked_at FROM agent_tokens WHERE id = ?").get(retiredKey.id).revoked_at, null);
    const extra = await request(base, workerPaths[0], {
      method: "POST",
      token: adminToken,
      body: { force: true },
    });
    assert.equal(extra.response.status, 400);
    const missing = await request(base, `/api/admin/employees/${crypto.randomUUID()}/deactivate`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(missing.response.status, 404);
    const notAWorker = await request(base, `/api/admin/employees/${admin.id}/deactivate`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(notAWorker.response.status, 404);
    assert.equal(db.prepare("SELECT active FROM employees WHERE id = ?").get(admin.id).active, 1);
    assert.equal(db.prepare("SELECT active FROM employees WHERE id = ?").get(worker.id).active, 1);
    assert.equal(db.prepare("SELECT active FROM projects WHERE id = ?").get(yard.id).active, 1);

    const deactivated = await request(base, `/api/admin/employees/${worker.id}/deactivate`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(deactivated.response.status, 200);
    assert.equal(deactivated.data.active, false);
    assert.equal(deactivated.data.name, "ZZ Worker");
    const cliResult = cli(dbPath, ["deactivate-employee", "--username", "zz.cli.worker"]);
    assert.match(cliResult, /Deactivated zz.cli.worker/);
    const byButton = retirement(db, worker.id);
    const byCli = retirement(db, twin.id);
    assert.deepEqual(byButton, {
      active: 0,
      deactivated: true,
      sessionRevoked: true,
      passkeyRevoked: null,
    });
    assert.deepEqual(byCli, byButton);
    const stillClock = await request(base, "/api/clock", {
      method: "POST",
      token: workerToken,
      body: { action: "in", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(stillClock.response.status, 401);
    const stillLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker", pin: "246810" },
    });
    assert.equal(stillLogin.response.status, 401);
    const workerAudit = db
      .prepare(
        "SELECT actor, action, target_type FROM admin_audit WHERE action = 'employee.deactivate' AND target_id = ?",
      )
      .get(worker.id);
    assert.deepEqual(workerAudit, {
      actor: "ZZ Admin (zz.admin)",
      action: "employee.deactivate",
      target_type: "employee",
    });
    assert.equal(db.prepare("SELECT hours, clock_out_at FROM punches WHERE id = ?").get(historyPunch).hours, 6.5);
    assert.equal(db.prepare("SELECT signature, total_hours FROM timesheets WHERE id = ?").get(historySheet).signature, "ZZ Foreman");

    const reactivated = await request(base, `/api/admin/employees/${worker.id}/reactivate`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(reactivated.response.status, 200);
    assert.equal(reactivated.data.active, true);
    assert.match(reactivated.data.pin, /^\d{6}$/);
    assert.notEqual(reactivated.data.pin, "246810");
    const revived = db.prepare("SELECT active, deactivated_at FROM employees WHERE id = ?").get(worker.id);
    assert.equal(revived.active, 1);
    assert.equal(revived.deactivated_at, null);
    const oldSession = await request(base, "/api/me", { token: workerToken });
    assert.equal(oldSession.response.status, 401);
    const oldPin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker", pin: "246810" },
    });
    assert.equal(oldPin.response.status, 401);
    const again = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker", pin: reactivated.data.pin },
    });
    assert.equal(again.response.status, 200);
    const back = await request(base, "/api/clock", {
      method: "POST",
      token: again.data.token,
      body: { action: "in", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(back.response.status, 200, back.data?.error);
    await request(base, "/api/clock", {
      method: "POST",
      token: again.data.token,
      body: { action: "out", location: { status: "no_location", reason: "GPS off" } },
    });
    const reviveAudit = db
      .prepare("SELECT actor, action FROM admin_audit WHERE action = 'employee.reactivate' AND target_id = ?")
      .get(worker.id);
    assert.equal(reviveAudit.actor, "ZZ Admin (zz.admin)");

    const crewDeniedSite = await request(base, `/api/admin/projects/${yard.id}/deactivate`, {
      method: "POST",
      token: crewLogin.data.token,
      body: {},
    });
    assert.equal(crewDeniedSite.response.status, 403);
    const retiredSite = await request(base, `/api/admin/projects/${yard.id}/deactivate`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(retiredSite.response.status, 200);
    assert.equal(retiredSite.data.active, false);
    assert.equal(retiredSite.data.name, "ZZ Yard");
    const cliSite = cli(dbPath, ["delete-project", "--name", "ZZ Other Yard"]);
    assert.match(cliSite, /Hours and timesheets were kept/);
    assert.equal(db.prepare("SELECT active FROM projects WHERE id = ?").get(yard.id).active, 0);
    assert.equal(db.prepare("SELECT active FROM projects WHERE id = ?").get(other.id).active, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM projects WHERE id = ?").get(yard.id).n, 1);
    assert.equal(db.prepare("SELECT hours FROM punches WHERE id = ?").get(historyPunch).hours, 6.5);
    assert.equal(db.prepare("SELECT total_hours, signature FROM timesheets WHERE id = ?").get(historySheet).total_hours, 6.5);
    assert.equal(db.prepare("SELECT signature FROM timesheets WHERE id = ?").get(historySheet).signature, "ZZ Foreman");

    const crewSites = await request(base, "/api/projects", { token: again.data.token });
    assert.equal(crewSites.data.projects.some((row) => row.id === yard.id), false);
    const adminSites = await request(base, "/api/projects", { token: adminToken });
    assert.equal(adminSites.data.projects.some((row) => row.name === "ZZ Yard"), false);
    assert.equal(adminSites.data.projects.some((row) => row.name === "ZZ Other Yard"), false);
    const assignments = await request(base, "/api/admin/assignments", { token: adminToken });
    assert.equal(assignments.data.projects.some((row) => row.id === yard.id), false);
    const reassign = await request(base, `/api/admin/employees/${crew.id}/assignment`, {
      method: "POST",
      token: adminToken,
      body: { projectId: yard.id, foreman: "ZZ Foreman", inHouseForeman: false },
    });
    assert.equal(reassign.response.status, 400);
    assert.equal(db.prepare("SELECT assigned_project_id FROM employees WHERE id = ?").get(crew.id).assigned_project_id, other.id);
    const noClock = await request(base, "/api/clock", {
      method: "POST",
      token: again.data.token,
      body: { action: "in", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(noClock.response.status, 400);
    const companies = await request(base, "/api/admin/companies?scope=all", { token: adminToken });
    const saved = companies.data.companies
      .flatMap((row) => row.sites)
      .find((row) => row.name === "ZZ Yard");
    assert.equal(saved.active, false);
    const review = await request(base, "/api/admin/week?weekEnding=2026-12-13", { token: adminToken });
    const person = review.data.employees.find((row) => row.name === "ZZ Worker");
    assert.ok(person.total >= 6.5);
    assert.equal(
      person.projects.some((row) => row.projectName.includes("ZZ Yard") && !row.projectName.includes("Main St")),
      true,
    );
    const siteAudit = db
      .prepare(
        "SELECT actor, action, target_type FROM admin_audit WHERE action = 'project.deactivate' AND target_id = ?",
      )
      .get(yard.id);
    assert.deepEqual(siteAudit, {
      actor: "ZZ Admin (zz.admin)",
      action: "project.deactivate",
      target_type: "project",
    });
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
