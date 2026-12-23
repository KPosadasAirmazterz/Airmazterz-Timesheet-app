process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createEmployee } from "../server/accounts.js";
import { createAdminInvite } from "../server/admin-invites.js";
import { createAgentToken } from "../server/agent.js";
import { createApp } from "../server/app.js";
import { hashToken } from "../server/auth.js";
import { openDatabase } from "../server/db.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADMIN_PASS = "correct-horse";
const NEXT_PASS = "brand-new-pass";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-invite-"));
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
  return request(base, "/api/login", { method: "POST", body: { username, pin } });
}

function tokenFromUrl(url) {
  return url.split("/").pop();
}

function storedInvite(db, token) {
  return db.prepare("SELECT * FROM admin_invites WHERE token_hash = ?").get(hashToken(token));
}

test("admin invite APIs reject missing, crew, and API-key callers", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: ADMIN_PASS,
      role: "admin",
    });
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810", role: "employee" });
    const crew = await login(base, "crew.one", "246810");
    const key = createAgentToken(db, "Invite Bot", { createdBy: admin.id });

    const anonList = await request(base, "/api/admin/admins");
    assert.equal(anonList.response.status, 401);
    const anonCreate = await request(base, "/api/admin/admins", {
      method: "POST",
      body: { name: "New Admin", username: "new.admin" },
    });
    assert.equal(anonCreate.response.status, 401);
    const anonInvite = await request(base, `/api/admin/admins/${admin.id}/invite`, { method: "POST", body: {} });
    assert.equal(anonInvite.response.status, 401);

    const crewList = await request(base, "/api/admin/admins", { token: crew.data.token });
    assert.equal(crewList.response.status, 403);
    const crewCreate = await request(base, "/api/admin/admins", {
      method: "POST",
      token: crew.data.token,
      body: { name: "New Admin", username: "new.admin" },
    });
    assert.equal(crewCreate.response.status, 403);

    const keyList = await request(base, "/api/admin/admins", { token: key.token });
    assert.equal(keyList.response.status, 401);
  } finally {
    await harness.close();
  }
});

test("lists active admins and stores only a hash of a set-password token", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const office = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: ADMIN_PASS,
      role: "admin",
    });
    await createEmployee(db, { username: "t.do", name: "T Do", pin: ADMIN_PASS, role: "admin" });
    await createEmployee(db, { username: "old.admin", name: "Old Admin", pin: ADMIN_PASS, role: "admin" });
    db.prepare("UPDATE employees SET active = 0 WHERE username = ?").run("old.admin");
    const signedIn = await login(base, "office.admin", ADMIN_PASS);

    const listed = await request(base, "/api/admin/admins", { token: signedIn.data.token });
    assert.equal(listed.response.status, 200);
    assert.deepEqual(
      listed.data.admins.map((row) => row.username).sort(),
      ["office.admin", "t.do"],
    );
    assert.equal(listed.data.admins.every((row) => row.active === true), true);
    assert.equal(listed.data.admins.some((row) => row.name === "T Do"), true);

    const target = listed.data.admins.find((row) => row.username === "t.do");
    const created = await request(base, `/api/admin/admins/${target.id}/invite`, {
      method: "POST",
      token: signedIn.data.token,
      body: {},
    });
    assert.equal(created.response.status, 201);
    assert.match(created.data.url, /\/admin\/setup\/[A-Za-z0-9_-]+$/);
    const token = tokenFromUrl(created.data.url);
    const row = storedInvite(db, token);
    assert.ok(row);
    assert.equal(row.token_hash, hashToken(token));
    assert.equal(row.token_hash.includes(token), false);
    const dump = db.prepare("SELECT token_hash FROM admin_invites").all();
    assert.equal(dump.some((item) => item.token_hash === token), false);
    const hours = (Date.parse(created.data.expiresAt) - Date.now()) / 36e5;
    assert.ok(hours > 71 && hours <= 72.1);
    assert.equal(office.username, "office.admin");
  } finally {
    await harness.close();
  }
});

test("a new invite revokes the previous unused link and expired or reused links fail", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: ADMIN_PASS,
      role: "admin",
    });
    const target = await createEmployee(db, {
      username: "t.do",
      name: "T Do",
      pin: ADMIN_PASS,
      role: "admin",
    });
    const signedIn = await login(base, "office.admin", ADMIN_PASS);
    const first = await request(base, `/api/admin/admins/${target.id}/invite`, {
      method: "POST",
      token: signedIn.data.token,
      body: {},
    });
    const firstToken = tokenFromUrl(first.data.url);
    const second = await request(base, `/api/admin/admins/${target.id}/invite`, {
      method: "POST",
      token: signedIn.data.token,
      body: {},
    });
    const secondToken = tokenFromUrl(second.data.url);
    assert.notEqual(firstToken, secondToken);

    const stale = await request(base, `/api/admin-setup/${firstToken}`);
    assert.equal(stale.response.status, 404);
    assert.equal(stale.data.error, "This link is not valid.");

    db.prepare("UPDATE admin_invites SET expires_at = ? WHERE token_hash = ?").run(
      "2000-01-01T00:00:00.000Z",
      hashToken(secondToken),
    );
    const expired = await request(base, `/api/admin-setup/${secondToken}`);
    assert.equal(expired.response.status, 410);
    assert.equal(expired.data.error, "This link has expired.");

    const third = await request(base, `/api/admin/admins/${target.id}/invite`, {
      method: "POST",
      token: signedIn.data.token,
      body: {},
    });
    const liveToken = tokenFromUrl(third.data.url);
    const opened = await request(base, `/api/admin-setup/${liveToken}`);
    assert.equal(opened.response.status, 200);
    assert.equal(opened.data.name, "T Do");
    assert.equal(opened.data.username, "t.do");

    const mismatch = await request(base, `/api/admin-setup/${liveToken}`, {
      method: "POST",
      body: { password: NEXT_PASS, confirmPassword: "other-password" },
    });
    assert.equal(mismatch.response.status, 400);

    const weak = await request(base, `/api/admin-setup/${liveToken}`, {
      method: "POST",
      body: { password: "short", confirmPassword: "short" },
    });
    assert.equal(weak.response.status, 400);
    assert.equal(weak.data.error, "Admin passwords must be at least 10 characters and include a letter.");

    const saved = await request(base, `/api/admin-setup/${liveToken}`, {
      method: "POST",
      body: { password: NEXT_PASS, confirmPassword: NEXT_PASS },
    });
    assert.equal(saved.response.status, 200);
    const used = storedInvite(db, liveToken);
    assert.ok(used.used_at);

    const reuseGet = await request(base, `/api/admin-setup/${liveToken}`);
    assert.equal(reuseGet.response.status, 410);
    assert.equal(reuseGet.data.error, "This link was already used.");
    const reusePost = await request(base, `/api/admin-setup/${liveToken}`, {
      method: "POST",
      body: { password: "another-new-pass", confirmPassword: "another-new-pass" },
    });
    assert.equal(reusePost.response.status, 410);

    const bogus = await request(base, `/api/admin-setup/${crypto.randomBytes(32).toString("base64url")}`);
    assert.equal(bogus.response.status, 404);

    const oldLogin = await login(base, "t.do", ADMIN_PASS);
    assert.equal(oldLogin.response.status, 401);
    const newLogin = await login(base, "t.do", NEXT_PASS);
    assert.equal(newLogin.response.status, 200);
    assert.equal(newLogin.data.employee.name, "T Do");
  } finally {
    await harness.close();
  }
});

test("adding an admin creates an account that cannot sign in until the invite is used", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: ADMIN_PASS,
      role: "admin",
    });
    const signedIn = await login(base, "office.admin", ADMIN_PASS);
    const created = await request(base, "/api/admin/admins", {
      method: "POST",
      token: signedIn.data.token,
      body: { name: "Pat Admin", username: "Pat.Admin" },
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.admin.username, "pat.admin");
    assert.equal(created.data.admin.name, "Pat Admin");
    const row = db.prepare("SELECT password_hash, role, active FROM employees WHERE username = ?").get("pat.admin");
    assert.equal(row.role, "admin");
    assert.equal(row.active, 1);
    assert.equal(await bcrypt.compare("", row.password_hash), false);
    assert.equal(await bcrypt.compare(ADMIN_PASS, row.password_hash), false);

    const empty = await login(base, "pat.admin", "");
    assert.equal(empty.response.status, 400);
    const guess = await login(base, "pat.admin", ADMIN_PASS);
    assert.equal(guess.response.status, 401);

    const token = tokenFromUrl(created.data.url);
    const setup = await request(base, `/api/admin-setup/${token}`, {
      method: "POST",
      body: { password: NEXT_PASS, confirmPassword: NEXT_PASS },
    });
    assert.equal(setup.response.status, 200);
    const ready = await login(base, "pat.admin", NEXT_PASS);
    assert.equal(ready.response.status, 200);
    assert.equal(ready.data.employee.name, "Pat Admin");

    const duplicate = await request(base, "/api/admin/admins", {
      method: "POST",
      token: signedIn.data.token,
      body: { name: "Pat Again", username: "pat.admin" },
    });
    assert.equal(duplicate.response.status, 400);
  } finally {
    await harness.close();
  }
});

test("using a reset link signs out that admin's other sessions", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: ADMIN_PASS,
      role: "admin",
    });
    const target = await createEmployee(db, {
      username: "t.do",
      name: "T Do",
      pin: ADMIN_PASS,
      role: "admin",
    });
    const office = await login(base, "office.admin", ADMIN_PASS);
    const stale = await login(base, "t.do", ADMIN_PASS);
    const invite = await request(base, `/api/admin/admins/${target.id}/invite`, {
      method: "POST",
      token: office.data.token,
      body: {},
    });
    const token = tokenFromUrl(invite.data.url);
    const saved = await request(base, `/api/admin-setup/${token}`, {
      method: "POST",
      body: { password: NEXT_PASS, confirmPassword: NEXT_PASS },
    });
    assert.equal(saved.response.status, 200);
    const still = await request(base, "/api/me", { token: stale.data.token });
    assert.equal(still.response.status, 401);
    const officeStill = await request(base, "/api/me", { token: office.data.token });
    assert.equal(officeStill.response.status, 200);
  } finally {
    await harness.close();
  }
});

test("create-admin-invite prints a one-time link and stores only its hash", async () => {
  const harness = await start();
  const { db, dbPath, base } = harness;
  try {
    await createEmployee(db, { username: "t.do", name: "T Do", pin: ADMIN_PASS, role: "admin" });
    const output = execFileSync(process.execPath, ["server/cli.js", "create-admin-invite", "t.do", "--origin", base], {
      cwd: repoRoot,
      env: { ...process.env, DB_PATH: dbPath },
      encoding: "utf8",
    });
    const match = /url: (\S+)/.exec(output);
    assert.ok(match);
    const token = tokenFromUrl(match[1]);
    assert.equal(output.includes(token), true);
    const row = storedInvite(db, token);
    assert.equal(row.token_hash, hashToken(token));
    const opened = await request(base, `/api/admin-setup/${token}`);
    assert.equal(opened.response.status, 200);
    const hashes = db.prepare("SELECT token_hash FROM admin_invites").all().map((item) => item.token_hash);
    assert.equal(hashes.includes(token), false);
  } finally {
    await harness.close();
  }
});

test("super admin and regular admin can both manage invite links", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const superAdmin = await createEmployee(db, {
      username: "p.mireles",
      name: "Patrick Mireles",
      pin: ADMIN_PASS,
      role: "admin",
    });
    assert.equal(db.prepare("SELECT role FROM employees WHERE id = ?").get(superAdmin.id).role, "superadmin");
    await createEmployee(db, { username: "t.do", name: "T Do", pin: ADMIN_PASS, role: "admin" });
    const superLogin = await login(base, "p.mireles", ADMIN_PASS);
    assert.equal(superLogin.response.status, 200);
    const listed = await request(base, "/api/admin/admins", { token: superLogin.data.token });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.admins.some((row) => row.username === "p.mireles"), true);
    assert.equal(listed.data.admins.some((row) => row.username === "t.do"), true);

    const invite = await request(base, `/api/admin/admins/${superAdmin.id}/invite`, {
      method: "POST",
      token: superLogin.data.token,
      body: {},
    });
    assert.equal(invite.response.status, 201);
    const token = tokenFromUrl(invite.data.url);
    const saved = await request(base, `/api/admin-setup/${token}`, {
      method: "POST",
      body: { password: NEXT_PASS, confirmPassword: NEXT_PASS },
    });
    assert.equal(saved.response.status, 200);
    const again = await login(base, "p.mireles", NEXT_PASS);
    assert.equal(again.response.status, 200);
    assert.equal(again.data.employee.role, "superadmin");

    const regular = await login(base, "t.do", ADMIN_PASS);
    const regularList = await request(base, "/api/admin/admins", { token: regular.data.token });
    assert.equal(regularList.response.status, 200);
    const invoice = await request(base, "/api/admin/invoice", { token: regular.data.token });
    assert.equal(invoice.response.status, 403);
  } finally {
    await harness.close();
  }
});

test("invite helper hashes tokens the same way sessions do", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-invite-hash-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: ADMIN_PASS,
      role: "admin",
    });
    const invite = createAdminInvite(db, admin.id, "cli", "http://localhost:3000");
    const token = tokenFromUrl(invite.url);
    assert.equal(hashToken(token), crypto.createHash("sha256").update(token).digest("hex"));
    assert.equal(db.prepare("SELECT token_hash FROM admin_invites").get().token_hash, hashToken(token));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
