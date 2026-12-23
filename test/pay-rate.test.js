import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { addDays, todayChicago } from "../server/time.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-rate-"));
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
  if (text) data = JSON.parse(text);
  return { response, data, text };
}

function assertNoRate(text) {
  assert.equal(text.includes("17.65"), false);
  assert.equal(text.includes("18.4"), false);
  assert.equal(text.includes("11.25"), false);
  assert.equal(text.includes("99.99"), false);
  assert.equal(text.includes("hourlyRate"), false);
  assert.equal(text.includes("hourly_rate"), false);
  assert.equal(text.includes("pay_rate"), false);
  assert.equal(text.includes("Hourly rate"), false);
}

test("an admin saves an hourly rate from the dashboard and a worker never sees it", async () => {
  const harness = await start();
  try {
    const admin = await createEmployee(harness.db, {
      username: "zz.office",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "superadmin",
    });
    const worker = await createEmployee(harness.db, { username: "zzdemo", name: "zzdemo", pin: "246810" });
    const project = createProject(harness.db, { name: "ZZ Demo Yard", ownerId: admin.id });
    harness.db
      .prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?")
      .run(project.id, "ZZ Foreman", worker.id);

    const adminLogin = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "zz.office", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const before = await request(harness.base, "/api/admin/assignments", { token: adminToken });
    assert.equal(before.data.workers.find((row) => row.id === worker.id).hourlyRate, null);

    const saved = await request(harness.base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token: adminToken,
      body: { hourlyRate: 17.65 },
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.data.hourlyRate, 17.65);
    assert.equal(saved.data.effectiveDate, todayChicago());
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM pay_rates").get().n, 1);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM agent_audit").get().n, 0);

    const again = await request(harness.base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token: adminToken,
      body: { hourlyRate: 18.4 },
    });
    assert.equal(again.response.status, 200);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM pay_rates").get().n, 2);

    const today = todayChicago();
    harness.db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run("old-rate", worker.id, 11.25, addDays(today, -7), "2020-01-01T00:00:00.000Z");
    harness.db.prepare(
      "INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run("future-rate", worker.id, 99.99, addDays(today, 7), new Date().toISOString());

    const listed = await request(harness.base, "/api/admin/assignments", { token: adminToken });
    assert.equal(listed.data.workers.find((row) => row.id === worker.id).hourlyRate, 18.4);

    const blank = await request(harness.base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token: adminToken,
      body: { hourlyRate: "" },
    });
    assert.equal(blank.response.status, 400);
    assert.equal(blank.data.error, "Enter an hourly rate.");

    for (const hourlyRate of [0, 500.01, -1]) {
      const rejected = await request(harness.base, `/api/admin/employees/${worker.id}/pay-rate`, {
        method: "POST",
        token: adminToken,
        body: { hourlyRate },
      });
      assert.equal(rejected.response.status, 400);
      assert.equal(rejected.data.error, "Enter an hourly rate greater than 0 and at most 500.");
    }
    const dated = await request(harness.base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token: adminToken,
      body: { hourlyRate: 20, effectiveDate: "2020-01-01" },
    });
    assert.equal(dated.response.status, 400);
    assert.match(dated.data.error, /Unknown field/);

    const workerLogin = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "zzdemo", pin: "246810" },
    });
    const token = workerLogin.data.token;
    assertNoRate(workerLogin.text);
    const paths = ["/api/me", "/api/week", "/api/projects"];
    for (const urlPath of paths) {
      const result = await request(harness.base, urlPath, { token });
      assert.equal(result.response.status, 200);
      assertNoRate(result.text);
    }
    const clockIn = await request(harness.base, "/api/clock", {
      method: "POST",
      token,
      body: { action: "in", projectId: "other", location: { status: "captured", latitude: 32.78, longitude: -96.8, accuracy: 10, capturedAt: new Date().toISOString() } },
    });
    assert.equal(clockIn.response.status, 200);
    assertNoRate(clockIn.text);
    const denied = await request(harness.base, "/api/admin/assignments", { token });
    assert.equal(denied.response.status, 403);
    assertNoRate(denied.text);
    const deniedSave = await request(harness.base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token,
      body: { hourlyRate: 40 },
    });
    assert.equal(deniedSave.response.status, 403);
    assertNoRate(deniedSave.text);
    const agent = await request(harness.base, "/api/agent/commands", {
      method: "POST",
      token,
      body: { command: "employee.set_pay_rate", args: { employee: "zzdemo", hourlyRate: 40, effectiveDate: today } },
    });
    assert.equal(agent.response.status, 401);
    assertNoRate(agent.text);

    const page = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
    const script = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assertNoRate(page);
    assertNoRate(script);
    const dashboard = fs.readFileSync(new URL("../public/dashboard.js", import.meta.url), "utf8");
    assert.equal(dashboard.includes("Save rate"), false);
    assert.match(dashboard, /setTimeout\(\(\) => saveRate\(block, epoch\), 1000\)/);
    assert.match(dashboard, /\/api\/admin\/employees\/\$\{id\}\/pay-rate/);
    assert.equal(dashboard.includes("/api/agent/commands"), false);
  } finally {
    await harness.close();
  }
});
