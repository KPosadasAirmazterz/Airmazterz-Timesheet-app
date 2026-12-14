import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { hashToken } from "../server/auth.js";
import { openDatabase } from "../server/db.js";
import { activitySummary } from "../public/activity-text.js";

const CURRENT = "correct-horse";
const NEXT = "brand-new-pass";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-pw-"));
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

async function login(base, username, pin) {
  return request(base, "/api/login", { method: "POST", body: { username, pin } });
}

function failures(db, username) {
  return db.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE username = ? AND success = 0").get(username).n;
}

async function stillHas(db, username, password) {
  const row = db.prepare("SELECT password_hash FROM employees WHERE username = ?").get(username);
  return bcrypt.compare(password, row.password_hash);
}

test("wrong current password is rejected and counted toward login lockout", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "office.admin", name: "Office Admin", pin: CURRENT, role: "admin" });
    const signedIn = await login(base, "office.admin", CURRENT);
    assert.equal(signedIn.response.status, 200);
    const before = failures(db, "office.admin");

    const wrong = await request(base, "/api/admin/password", {
      method: "POST",
      token: signedIn.data.token,
      body: { currentPassword: "not-the-password", newPassword: NEXT, confirmPassword: NEXT },
    });
    assert.equal(wrong.response.status, 400);
    assert.equal(wrong.data.error, "Current password is wrong.");
    assert.equal(failures(db, "office.admin"), before + 1);
    assert.equal(await stillHas(db, "office.admin", CURRENT), true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.password'").get().n, 0);

    for (let attempt = 2; attempt <= 5; attempt += 1) {
      const result = await request(base, "/api/admin/password", {
        method: "POST",
        token: signedIn.data.token,
        body: { currentPassword: `guess-${attempt}`, newPassword: NEXT, confirmPassword: NEXT },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 400, `attempt ${attempt}`);
    }

    const locked = await login(base, "office.admin", CURRENT);
    assert.equal(locked.response.status, 429);
    assert.match(locked.data.error, /Too many attempts/);
    assert.equal(await stillHas(db, "office.admin", CURRENT), true);
    const lock = db
      .prepare("SELECT locked_until FROM lockouts WHERE subject_type = 'account' AND subject_key = ?")
      .get("office.admin");
    assert.ok(new Date(lock.locked_until).getTime() > Date.now());
  } finally {
    await harness.close();
  }
});

test("mismatched confirmation does not change the password or count as a failure", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "office.admin", name: "Office Admin", pin: CURRENT, role: "admin" });
    const signedIn = await login(base, "office.admin", CURRENT);
    const before = failures(db, "office.admin");
    const mismatch = await request(base, "/api/admin/password", {
      method: "POST",
      token: signedIn.data.token,
      body: { currentPassword: CURRENT, newPassword: NEXT, confirmPassword: "brand-new-pass-typo" },
    });
    assert.equal(mismatch.response.status, 400);
    assert.equal(mismatch.data.error, "New password and confirmation do not match.");
    assert.equal(failures(db, "office.admin"), before);
    assert.equal(await stillHas(db, "office.admin", CURRENT), true);
    assert.equal(await stillHas(db, "office.admin", NEXT), false);
  } finally {
    await harness.close();
  }
});

test("a too-weak new password is rejected", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "office.admin", name: "Office Admin", pin: CURRENT, role: "admin" });
    const signedIn = await login(base, "office.admin", CURRENT);
    const before = failures(db, "office.admin");
    const weak = await request(base, "/api/admin/password", {
      method: "POST",
      token: signedIn.data.token,
      body: { currentPassword: CURRENT, newPassword: "1234567890", confirmPassword: "1234567890" },
    });
    assert.equal(weak.response.status, 400);
    assert.equal(weak.data.error, "Admin passwords must be at least 10 characters and include a letter.");
    assert.equal(failures(db, "office.admin"), before);
    assert.equal(await stillHas(db, "office.admin", CURRENT), true);

    const same = await request(base, "/api/admin/password", {
      method: "POST",
      token: signedIn.data.token,
      body: { currentPassword: CURRENT, newPassword: CURRENT, confirmPassword: CURRENT },
    });
    assert.equal(same.response.status, 400);
    assert.equal(same.data.error, "Choose a new password that is different from the current one.");
    assert.equal(await stillHas(db, "office.admin", CURRENT), true);
  } finally {
    await harness.close();
  }
});

test("crew accounts cannot change a password", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "office.admin", name: "Office Admin", pin: CURRENT, role: "admin" });
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const anon = await request(base, "/api/admin/password", {
      method: "POST",
      body: { currentPassword: CURRENT, newPassword: NEXT, confirmPassword: NEXT },
    });
    assert.equal(anon.response.status, 401);
    assert.equal(anon.data.error, "Login required.");

    const crew = await login(base, "crew.one", "246810");
    const denied = await request(base, "/api/admin/password", {
      method: "POST",
      token: crew.data.token,
      body: { currentPassword: "246810", newPassword: NEXT, confirmPassword: NEXT },
    });
    assert.equal(denied.response.status, 403);
    assert.equal(denied.data.error, "Administrator login required.");
    assert.equal(await stillHas(db, "crew.one", "246810"), true);
    assert.equal(await stillHas(db, "office.admin", CURRENT), true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'admin.password'").get().n, 0);

    const page = await request(base, "/admin");
    assert.match(page.text, /id="password-form"/);
    assert.match(page.text, /Current password/);
    assert.match(page.text, /Confirm new password/);
    const crewPage = await request(base, "/");
    assert.doesNotMatch(crewPage.text, /password-form/);
    assert.doesNotMatch(crewPage.text, /Change password/);
  } finally {
    await harness.close();
  }
});

test("a successful change replaces the password, revokes other sessions, and audits no secret", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: CURRENT,
      role: "admin",
    });
    await createEmployee(db, {
      username: "other.admin",
      name: "Other Admin",
      pin: "other-admin-pass",
      role: "admin",
    });
    const first = await login(base, "office.admin", CURRENT);
    const second = await login(base, "office.admin", CURRENT);
    const other = await login(base, "other.admin", "other-admin-pass");
    assert.equal(first.response.status, 200);
    assert.equal(second.response.status, 200);
    const rotated = await request(base, "/api/me", { token: first.data.token });
    assert.equal(rotated.response.status, 401);

    const stale = "stale-session-token-0123456789abcdef";
    db.prepare(
      `INSERT INTO sessions (id, token_hash, employee_id, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    ).run(
      crypto.randomUUID(),
      hashToken(stale),
      admin.id,
      new Date().toISOString(),
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    );

    const changed = await request(base, "/api/admin/password", {
      method: "POST",
      token: second.data.token,
      body: { currentPassword: CURRENT, newPassword: NEXT, confirmPassword: NEXT },
    });
    assert.equal(changed.response.status, 200);
    assert.equal(
      changed.data.message,
      "Password changed. This browser stays signed in. Other sessions were signed out.",
    );
    assert.equal(JSON.stringify(changed.data).includes(CURRENT), false);
    assert.equal(JSON.stringify(changed.data).includes(NEXT), false);

    const hash = db.prepare("SELECT password_hash FROM employees WHERE id = ?").get(admin.id).password_hash;
    assert.match(hash, /^\$2a\$12\$/);
    assert.equal(hash.includes(NEXT), false);
    assert.equal(await bcrypt.compare(NEXT, hash), true);
    assert.equal(await bcrypt.compare(CURRENT, hash), false);

    const kept = await request(base, "/api/me", { token: second.data.token });
    assert.equal(kept.response.status, 200);
    const revoked = await request(base, "/api/me", { token: stale });
    assert.equal(revoked.response.status, 401);
    const untouched = await request(base, "/api/me", { token: other.data.token });
    assert.equal(untouched.response.status, 200);

    const currentSession = db.prepare("SELECT revoked_at FROM sessions WHERE token_hash = ?").get(hashToken(second.data.token));
    const otherSession = db.prepare("SELECT revoked_at FROM sessions WHERE token_hash = ?").get(hashToken(stale));
    assert.equal(currentSession.revoked_at, null);
    assert.ok(otherSession.revoked_at);

    const oldLogin = await login(base, "office.admin", CURRENT);
    assert.equal(oldLogin.response.status, 401);
    const newLogin = await login(base, "office.admin", NEXT);
    assert.equal(newLogin.response.status, 200);
    assert.equal(newLogin.data.employee.username, "office.admin");

    const audit = db.prepare("SELECT * FROM admin_audit WHERE action = 'admin.password'").all();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor, "Office Admin (office.admin)");
    assert.equal(audit[0].target_type, "employee");
    assert.equal(audit[0].target_id, admin.id);
    assert.deepEqual(Object.keys(JSON.parse(audit[0].before_json)).sort(), ["name", "username"]);
    assert.deepEqual(Object.keys(JSON.parse(audit[0].after_json)).sort(), ["name", "username"]);
    const details = `${audit[0].before_json}\n${audit[0].after_json}\n${audit[0].actor}`;
    assert.equal(details.includes(CURRENT), false);
    assert.equal(details.includes(NEXT), false);
    assert.equal(details.toLowerCase().includes("password"), false);
    assert.doesNotMatch(details, /\$2[ab]\$/);

    const feed = await request(base, "/api/admin/activity?limit=20", { token: newLogin.data.token });
    assert.equal(feed.response.status, 200);
    const entry = feed.data.entries.find((row) => row.action === "admin.password");
    const summary = activitySummary(entry);
    assert.equal(summary.label, "Changed password");
    assert.equal(summary.title, "Changed password · Office Admin");
    const rendered = JSON.stringify({ entry, summary });
    assert.equal(rendered.includes(CURRENT), false);
    assert.equal(rendered.includes(NEXT), false);
    assert.doesNotMatch(rendered, /\$2[ab]\$/);
  } finally {
    await harness.close();
  }
});
