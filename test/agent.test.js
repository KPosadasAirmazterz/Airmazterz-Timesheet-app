import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { allowAgentCall } from "../server/agent.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-agent-"));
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

async function agent(base, token, body, origin) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin) headers.Origin = origin;
  const response = await fetch(`${base}/api/agent/commands`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

function insertPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.91, -96.63, 10, ?, 'captured', 32.94, -96.72, 12, ?)`,
  ).run(id, employeeId, projectId, clockIn, clockOut, hours, clockIn, clockOut);
  return id;
}

test("agent rate limit is 60 calls per minute", () => {
  const key = `test-${crypto.randomUUID()}`;
  const startAt = Date.parse("2026-12-10T00:00:00.000Z");
  for (let i = 0; i < 60; i += 1) assert.equal(allowAgentCall(key, startAt + i), true);
  assert.equal(allowAgentCall(key, startAt + 61), false);
  assert.equal(allowAgentCall(key, startAt + 61_000), true);
});

test("agent commands, tokens, audit, and weekly overtime", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const { createAgentToken, revokeAgentToken } = await import("../server/agent.js");
    const created = createAgentToken(db, "TEST Agent");
    const token = created.token;
    assert.equal(db.prepare("SELECT token_hash FROM agent_tokens WHERE id = ?").get(created.id).token_hash.includes(token), false);

    const made = await agent(base, token, {
      command: "employee.create",
      args: { username: "test.agent", name: "TEST Agent Worker", pin: "246810" },
    });
    assert.equal(made.response.status, 200);
    assert.equal(made.data.username, "test.agent");
    assert.equal(made.data.pin, undefined);
    const hash = db.prepare("SELECT password_hash FROM employees WHERE id = ?").get(made.data.id).password_hash;
    assert.match(hash, /^\$2[ab]\$/);

    const extra = await agent(base, token, {
      command: "employee.create",
      args: { username: "test.other", name: "Other", pin: "135790", note: "nope" },
    });
    assert.equal(extra.response.status, 400);
    assert.match(extra.data.error, /Unknown field/);

    const unknown = await agent(base, token, { command: "employee.delete", args: {} });
    assert.equal(unknown.response.status, 400);
    assert.equal(unknown.data.error, "Unknown command.");

    const rate = await agent(base, token, {
      command: "employee.set_pay_rate",
      args: { employee: "test.agent", hourlyRate: 22.5, effectiveDate: "2026-12-14" },
    });
    assert.equal(rate.response.status, 200);
    assert.equal(rate.data.hourlyRate, 22.5);
    const again = await agent(base, token, {
      command: "employee.set_pay_rate",
      args: { employee: made.data.id, hourlyRate: 24, effectiveDate: "2027-01-04" },
    });
    assert.equal(again.response.status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM pay_rates").get().n, 2);

    const project = createProject(db, { name: "TEST Project" });
    const early = insertPunch(db, {
      employeeId: made.data.id,
      projectId: project.id,
      clockIn: "2026-11-23T14:00:00.000Z",
      clockOut: "2026-11-24T20:00:00.000Z",
      hours: 30,
    });
    const later = insertPunch(db, {
      employeeId: made.data.id,
      projectId: project.id,
      clockIn: "2026-11-24T15:00:00.000Z",
      clockOut: "2026-11-25T11:00:00.000Z",
      hours: 20,
    });
    const before = db.prepare("SELECT in_lat, out_lng, clock_out_at FROM punches WHERE id = ?").get(later);
    const corrected = await agent(base, token, {
      command: "punch.correct",
      args: {
        punchId: later,
        clockOutAt: "2026-11-24T20:00:00.000Z",
        reason: "Left at 2 PM",
      },
    });
    assert.equal(corrected.response.status, 200);
    assert.equal(corrected.data.hours, 5);
    assert.equal(corrected.data.weeklyTotal, 35);
    assert.equal(corrected.data.weeklyRegular, 35);
    assert.equal(corrected.data.weeklyOvertime, 0);
    const after = db.prepare("SELECT * FROM punches WHERE id = ?").get(later);
    assert.equal(after.original_clock_out_at, before.clock_out_at);
    assert.equal(after.in_lat, before.in_lat);
    assert.equal(after.out_lng, before.out_lng);
    assert.equal(after.correction_reason, "Left at 2 PM");
    assert.equal(early.length > 0, true);

    const missing = await agent(base, null, { command: "employee.create", args: { username: "x", name: "X", pin: "246810" } });
    assert.equal(missing.response.status, 401);
    const bad = await agent(base, "not-a-real-token-value-0123456789", {
      command: "employee.create",
      args: { username: "x", name: "X", pin: "246810" },
    });
    assert.equal(bad.response.status, 401);
    revokeAgentToken(db, created.id);
    const revoked = await agent(base, token, { command: "employee.update", args: { username: "test.agent", active: false } });
    assert.equal(revoked.response.status, 401);
    assert.equal(db.prepare("SELECT active FROM employees WHERE username = ?").get("test.agent").active, 1);

    const crew = await createEmployee(db, { username: "test.crew", name: "TEST Crew", pin: "135790" });
    const admin = await createEmployee(db, {
      username: "test.boss",
      name: "TEST Boss",
      pin: "correct-horse",
      role: "admin",
    });
    const crewLogin = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "test.crew", pin: "135790" }),
    });
    const crewToken = (await crewLogin.json()).token;
    const adminLogin = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "test.boss", pin: "correct-horse" }),
    });
    const adminToken = (await adminLogin.json()).token;
    assert.equal((await agent(base, crewToken, { command: "employee.update", args: { id: crew.id, active: false } })).response.status, 401);
    assert.equal((await agent(base, adminToken, { command: "employee.update", args: { id: admin.id, name: "Nope" } })).response.status, 401);

    const fresh = createAgentToken(db, "TEST Agent Two");
    const me = await fetch(`${base}/api/me`, { headers: { Authorization: `Bearer ${fresh.token}` } });
    const review = await fetch(`${base}/api/admin/week`, { headers: { Authorization: `Bearer ${fresh.token}` } });
    const reviewBody = await review.json();
    assert.equal(me.status, 401);
    assert.equal(review.status, 200);
    assert.ok(Array.isArray(reviewBody.employees));
    const foreign = await agent(base, fresh.token, { command: "employee.update", args: { username: "test.agent", name: "TEST Agent Worker" } }, "https://evil.example");
    assert.equal(foreign.response.status, 403);

    const audit = db.prepare("SELECT command, result, args_json, token_label, message FROM agent_audit ORDER BY id").all();
    const createRow = audit.find((row) => row.command === "employee.create" && row.result === "ok");
    assert.equal(createRow.token_label, "TEST Agent");
    assert.match(createRow.args_json, /\[redacted\]/);
    assert.equal(createRow.args_json.includes("246810"), false);
    assert.ok(audit.some((row) => row.result === "error" && row.command === "employee.delete"));
    assert.ok(audit.some((row) => row.command == null || row.result === "error"));
    assert.equal(JSON.stringify(audit).includes("246810"), false);
  } finally {
    await harness.close();
  }
});
