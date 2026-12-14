import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import Database from "better-sqlite3";
import { createEmployee } from "../server/accounts.js";
import { createAgentToken } from "../server/agent.js";
import { createApp } from "../server/app.js";
import { hashToken } from "../server/auth.js";
import { openDatabase } from "../server/db.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-keys-"));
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

async function login(base, username, pin) {
  const result = await request(base, "/api/login", {
    method: "POST",
    body: { username, pin },
  });
  assert.equal(result.response.status, 200);
  return result.data.token;
}

function cli(dbPath, args) {
  return execFileSync(process.execPath, ["server/cli.js", ...args], {
    cwd: repoRoot,
    env: { ...process.env, DB_PATH: dbPath },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function assertAbsent(blob, secret) {
  assert.equal(String(blob).includes(secret), false);
}

test("legacy agent_tokens gain created_by and revoked_by without dropping keys", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-keys-old-"));
  const dbPath = path.join(dir, "old.sqlite");
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE agent_tokens (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    );
  `);
  raw.prepare(
    "INSERT INTO agent_tokens (id, label, token_hash, created_at) VALUES (?, ?, ?, ?)",
  ).run("old-id", "Old key", "abc123hash", "2026-01-01T00:00:00.000Z");
  raw.close();

  const db = openDatabase(dbPath);
  try {
    const columns = db.prepare("PRAGMA table_info(agent_tokens)").all().map((column) => column.name);
    assert.ok(columns.includes("created_by"));
    assert.ok(columns.includes("revoked_by"));
    const row = db.prepare("SELECT label, token_hash, created_by, revoked_by FROM agent_tokens WHERE id = ?").get("old-id");
    assert.equal(row.label, "Old key");
    assert.equal(row.token_hash, "abc123hash");
    assert.equal(row.created_by, null);
    assert.equal(row.revoked_by, null);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("admin API keys are shown once, act as that admin, and stay off crew and portal routes", async () => {
  const harness = await start();
  const { db, base, dbPath } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "test.boss",
      name: "TEST Boss",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "test.crew", name: "TEST Crew", pin: "135790" });
    const adminToken = await login(base, "test.boss", "correct-horse");
    const crewToken = await login(base, "test.crew", "135790");

    const crewCreate = await request(base, "/api/admin/agent-tokens", {
      method: "POST",
      token: crewToken,
      body: { label: "Crew key" },
    });
    assert.equal(crewCreate.response.status, 403);
    const crewList = await request(base, "/api/admin/agent-tokens", { token: crewToken });
    assert.equal(crewList.response.status, 403);
    const anon = await request(base, "/api/admin/agent-tokens", { method: "POST", body: { label: "Nope" } });
    assert.equal(anon.response.status, 401);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agent_tokens").get().n, 0);

    const blank = await request(base, "/api/admin/agent-tokens", {
      method: "POST",
      token: adminToken,
      body: { label: "   " },
    });
    assert.equal(blank.response.status, 400);

    const created = await request(base, "/api/admin/agent-tokens", {
      method: "POST",
      token: adminToken,
      body: { label: "TEST Bot" },
    });
    assert.equal(created.response.status, 201);
    const raw = created.data.token;
    assert.equal(typeof raw, "string");
    assert.ok(raw.length >= 20);
    assert.equal(created.data.label, "TEST Bot");
    assert.equal(created.data.token === created.data.id, false);

    const stored = db.prepare("SELECT * FROM agent_tokens WHERE id = ?").get(created.data.id);
    assert.equal(stored.token_hash, hashToken(raw));
    assert.equal(stored.token_hash.includes(raw), false);
    assert.equal(stored.created_by, admin.id);
    assert.equal(JSON.stringify(stored).includes(raw), false);

    const listed = await request(base, "/api/admin/agent-tokens", { token: adminToken });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.keys.length, 1);
    assert.equal(listed.data.keys[0].label, "TEST Bot");
    assert.equal(listed.data.keys[0].createdBy, "TEST Boss (test.boss)");
    assert.equal(listed.data.keys[0].status, "active");
    assert.equal(listed.data.keys[0].lastUsedAt, null);
    assertAbsent(listed.text, raw);
    assert.equal(Object.hasOwn(listed.data.keys[0], "token"), false);
    assert.equal(Object.hasOwn(listed.data.keys[0], "token_hash"), false);

    const createAudit = db.prepare("SELECT * FROM admin_audit WHERE action = 'api_key.create'").get();
    assert.equal(createAudit.actor, "TEST Boss (test.boss)");
    assert.equal(createAudit.target_id, created.data.id);
    assert.match(createAudit.after_json, /TEST Bot/);
    assertAbsent(createAudit.before_json, raw);
    assertAbsent(createAudit.after_json, raw);
    assertAbsent(createAudit.actor, raw);

    const review = await request(base, "/api/admin/week", { token: raw });
    assert.equal(review.response.status, 200);
    assert.ok(Array.isArray(review.data.employees));
    const mine = await request(base, "/api/admin/companies?scope=mine", { token: raw });
    assert.equal(mine.response.status, 200);
    assert.equal(mine.data.viewerId, admin.id);

    const company = await request(base, "/api/admin/companies", {
      method: "POST",
      token: raw,
      body: { name: "TEST Key Co", ownerId: admin.id, active: true },
    });
    assert.equal(company.response.status, 201);
    const companyAudit = db.prepare("SELECT actor, after_json FROM admin_audit WHERE action = 'company.create'").get();
    assert.equal(companyAudit.actor, "API key: TEST Bot");
    assertAbsent(companyAudit.after_json, raw);

    const sessionReview = await request(base, "/api/admin/week", { token: adminToken });
    assert.equal(sessionReview.response.status, 200);

    for (const [urlPath, method] of [
      ["/api/me", "GET"],
      ["/api/week", "GET"],
      ["/api/projects", "GET"],
      ["/api/clock", "POST"],
      ["/api/timesheets", "POST"],
      ["/api/logout", "POST"],
      ["/api/portal/timesheets", "GET"],
      ["/api/portal/logout", "POST"],
    ]) {
      const denied = await request(base, urlPath, { method, token: raw, body: method === "POST" ? {} : undefined });
      assert.equal(denied.response.status, 401, `${method} ${urlPath}`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM punches").get().n, 0);

    const authed = await request(base, "/api/agent/commands", {
      method: "POST",
      token: raw,
      body: { command: "employee.update", args: { username: "missing.person", name: "Nope" } },
    });
    assert.equal(authed.response.status, 400);

    const used = await request(base, "/api/admin/agent-tokens", { token: adminToken });
    assert.equal(typeof used.data.keys[0].lastUsedAt, "string");
    assertAbsent(used.text, raw);

    const revoked = await request(base, `/api/admin/agent-tokens/${created.data.id}/revoke`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(revoked.response.status, 200);
    assert.equal(revoked.data.status, "revoked");
    assertAbsent(revoked.text, raw);
    assert.equal(db.prepare("SELECT revoked_by FROM agent_tokens WHERE id = ?").get(created.data.id).revoked_by, admin.id);

    const revokeAudit = db.prepare("SELECT * FROM admin_audit WHERE action = 'api_key.revoke'").get();
    assert.equal(revokeAudit.actor, "TEST Boss (test.boss)");
    assertAbsent(JSON.stringify(revokeAudit), raw);

    const afterRevoke = await request(base, "/api/admin/week", { token: raw });
    assert.equal(afterRevoke.response.status, 401);
    const command = await request(base, "/api/agent/commands", {
      method: "POST",
      token: raw,
      body: { command: "employee.update", args: { username: "test.crew", active: false } },
    });
    assert.equal(command.response.status, 401);
    assert.equal(db.prepare("SELECT active FROM employees WHERE username = ?").get("test.crew").active, 1);

    const finalList = await request(base, "/api/admin/agent-tokens", { token: adminToken });
    assert.equal(finalList.data.keys[0].status, "revoked");
    assertAbsent(finalList.text, raw);
    const activity = await request(base, "/api/admin/activity?limit=50", { token: adminToken });
    assertAbsent(activity.text, raw);
    assertAbsent(JSON.stringify(db.prepare("SELECT * FROM admin_audit").all()), raw);
    assertAbsent(JSON.stringify(db.prepare("SELECT * FROM agent_audit").all()), raw);

    const printed = cli(dbPath, ["create-agent-token", "--label", "CLI Bot"]);
    const match = printed.match(/token: (\S+)/);
    assert.ok(match, printed);
    const cliToken = match[1];
    const listedCli = cli(dbPath, ["list-agent-tokens"]);
    assert.match(listedCli, /CLI Bot/);
    assertAbsent(listedCli, cliToken);
    const cliRow = db.prepare("SELECT token_hash, created_by FROM agent_tokens WHERE label = ?").get("CLI Bot");
    assert.equal(cliRow.token_hash, hashToken(cliToken));
    assert.equal(cliRow.created_by, null);
    assertAbsent(JSON.stringify(db.prepare("SELECT * FROM admin_audit").all()), cliToken);
    const cliReview = await request(base, "/api/admin/week", { token: cliToken });
    assert.equal(cliReview.response.status, 200);
    const cliMine = await request(base, "/api/admin/companies?scope=mine", { token: cliToken });
    assert.equal(cliMine.data.viewerId, null);
  } finally {
    await harness.close();
  }
});

test("a key pauses while its admin is deactivated and resumes without being revoked", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const boss = await createEmployee(db, {
      username: "test.boss",
      name: "TEST Boss",
      pin: "correct-horse",
      role: "admin",
    });
    const other = await createEmployee(db, {
      username: "test.other",
      name: "TEST Other",
      pin: "stable-horse",
      role: "admin",
    });
    const bossToken = await login(base, "test.boss", "correct-horse");
    const otherToken = await login(base, "test.other", "stable-horse");
    const created = await request(base, "/api/admin/agent-tokens", {
      method: "POST",
      token: bossToken,
      body: { label: "TEST Pause" },
    });
    const otherKey = await request(base, "/api/admin/agent-tokens", {
      method: "POST",
      token: otherToken,
      body: { label: "TEST Other Key" },
    });
    assert.equal(created.response.status, 201);
    assert.equal(otherKey.response.status, 201);
    const raw = created.data.token;
    const otherRaw = otherKey.data.token;
    const cliKey = createAgentToken(db, "CLI Pause");

    const before = await request(base, "/api/admin/week", { token: raw });
    assert.equal(before.response.status, 200);
    const beforeCommand = await request(base, "/api/agent/commands", {
      method: "POST",
      token: raw,
      body: { command: "employee.update", args: { username: "missing.person", name: "Nope" } },
    });
    assert.equal(beforeCommand.response.status, 400);
    const stamp = db.prepare("SELECT last_used_at, revoked_at FROM agent_tokens WHERE id = ?").get(created.data.id);
    assert.equal(typeof stamp.last_used_at, "string");
    assert.equal(stamp.revoked_at, null);

    db.prepare("UPDATE employees SET active = 0 WHERE id = ?").run(boss.id);

    const paused = await request(base, "/api/admin/week", { token: raw });
    assert.equal(paused.response.status, 401);
    const pausedCommand = await request(base, "/api/agent/commands", {
      method: "POST",
      token: raw,
      body: { command: "employee.update", args: { username: "missing.person", name: "Nope" } },
    });
    assert.equal(pausedCommand.response.status, 401);
    const held = db.prepare("SELECT last_used_at, revoked_at FROM agent_tokens WHERE id = ?").get(created.data.id);
    assert.equal(held.revoked_at, null);
    assert.equal(held.last_used_at, stamp.last_used_at);
    assert.equal((await request(base, "/api/admin/week", { token: otherRaw })).response.status, 200);
    assert.equal((await request(base, "/api/admin/week", { token: cliKey.token })).response.status, 200);

    db.prepare("UPDATE employees SET active = 1 WHERE id = ?").run(boss.id);

    const resumed = await request(base, "/api/admin/week", { token: raw });
    assert.equal(resumed.response.status, 200);
    const resumedCommand = await request(base, "/api/agent/commands", {
      method: "POST",
      token: raw,
      body: { command: "employee.update", args: { username: "missing.person", name: "Nope" } },
    });
    assert.equal(resumedCommand.response.status, 400);
    assert.equal(db.prepare("SELECT revoked_at FROM agent_tokens WHERE id = ?").get(created.data.id).revoked_at, null);
  } finally {
    await harness.close();
  }
});
