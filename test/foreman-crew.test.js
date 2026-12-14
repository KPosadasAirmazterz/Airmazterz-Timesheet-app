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
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-crew-"));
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

function punch(db, employeeId, projectId) {
  const monday = weekStartMonday(weekEndingForInstant(new Date()));
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, 6, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), employeeId, projectId, `${monday}T15:00:00.000Z`, `${monday}T21:00:00.000Z`);
}

test("a foreman sees only his own crew, and an admin sees every worker", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    const adminToken = adminLogin.data.token;

    const workerA = await createEmployee(db, { username: "crew.a", name: "Crew A", pin: "246810" });
    const workerB = await createEmployee(db, { username: "crew.b", name: "Crew B", pin: "135791" });
    const projectA = createProject(db, { name: "Yard A" });
    const projectB = createProject(db, { name: "Yard B" });
    const company = createCompany(db, { name: "ZZ Demo Co", ownerId: admin.id }, "test");
    assignProject(db, projectA.id, company.id, "test");
    assignProject(db, projectB.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      projectA.id,
      "Luis Mora",
      workerA.id,
    );
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      projectB.id,
      "Pat Lee",
      workerB.id,
    );
    punch(db, workerA.id, projectA.id);
    punch(db, workerB.id, projectB.id);

    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.demo", pin: "135790", active: true },
    });
    assert.equal(portal.response.status, 200);
    for (const [name, pin] of [
      ["Luis Mora", "222333"],
      ["Pat Lee", "444555"],
    ]) {
      const added = await request(base, `/api/admin/companies/${company.id}/foremen`, {
        method: "POST",
        token: adminToken,
        body: { name, pin },
      });
      assert.equal(added.response.status, 201);
    }

    const loginA = await request(base, "/api/login", { method: "POST", body: { username: "crew.a", pin: "246810" } });
    const loginB = await request(base, "/api/login", { method: "POST", body: { username: "crew.b", pin: "135791" } });
    const sheetA = await request(base, "/api/timesheets", { method: "POST", token: loginA.data.token, body: {} });
    const sheetB = await request(base, "/api/timesheets", { method: "POST", token: loginB.data.token, body: {} });
    assert.equal(sheetA.response.status, 201);
    assert.equal(sheetB.response.status, 201);

    const foremanA = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Luis Mora", pin: "222333" },
    });
    assert.equal(foremanA.response.status, 200);
    const queueA = await request(base, "/api/portal/timesheets", { token: foremanA.data.token });
    assert.equal(queueA.response.status, 200);
    assert.deepEqual(
      queueA.data.timesheets.map((row) => row.workerName),
      ["Crew A"],
    );
    const blocked = await request(base, `/api/portal/timesheets/${sheetB.data.id}/approve`, {
      method: "POST",
      token: foremanA.data.token,
      body: { pin: "222333" },
    });
    assert.equal(blocked.response.status, 403);
    assert.equal(blocked.data.error, "That timesheet is not for your crew.");

    const foremanB = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Pat Lee", pin: "444555" },
    });
    const queueB = await request(base, "/api/portal/timesheets", { token: foremanB.data.token });
    assert.deepEqual(
      queueB.data.timesheets.map((row) => row.workerName),
      ["Crew B"],
    );

    const roster = await request(base, "/api/admin/roster", { token: adminToken });
    assert.equal(roster.response.status, 200);
    const names = roster.data.workers.map((worker) => worker.name).sort();
    assert.deepEqual(names, ["Crew A", "Crew B"]);
  } finally {
    await harness.close();
  }
});
