import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { verifyStoredSecret } from "../server/auth.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

async function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-sec-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, options);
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

async function request(base, urlPath, { method = "GET", token, body, ip } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (ip) headers["X-Forwarded-For"] = ip;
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

function hashOf(db, username) {
  return db.prepare("SELECT password_hash FROM employees WHERE username = ?").get(username).password_hash;
}

function lockKeys(db) {
  return db
    .prepare("SELECT subject_type, subject_key FROM lockouts ORDER BY subject_type, subject_key")
    .all();
}

async function openPortal(db, { companyName, username, pin, adminId }) {
  const company = createCompany(db, { name: companyName, ownerId: adminId }, "test");
  await setCompanyPortal(db, company.id, { username, pin, active: true }, "test");
  return company;
}

test("stored secrets compare in constant time and only a matching legacy value is upgraded", async () => {
  const mismatch = await verifyStoredSecret("246810", "135790");
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.upgradeHash, null);
  const differentLength = await verifyStoredSecret("12", "12345678");
  assert.equal(differentLength.ok, false);
  const match = await verifyStoredSecret("246810", "246810");
  assert.equal(match.ok, true);
  assert.match(match.upgradeHash, /^\$2[ab]\$12\$/);
  assert.equal(await bcrypt.compare("246810", match.upgradeHash), true);
  const again = await verifyStoredSecret("246810", match.upgradeHash);
  assert.equal(again.ok, true);
  assert.equal(again.upgradeHash, null);
  const tooLong = `${"a".repeat(80)}Z`;
  const kept = await verifyStoredSecret(tooLong, tooLong);
  assert.equal(kept.ok, true);
  assert.equal(kept.upgradeHash, null);
});

test("a legacy plaintext PIN logs in once and is stored as bcrypt after that", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const bcryptBefore = hashOf(db, "crew.one");
    const first = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(first.response.status, 200);
    assert.equal(hashOf(db, "crew.one"), bcryptBefore);

    db.prepare("UPDATE employees SET password_hash = ? WHERE username = ?").run("246810", "crew.one");
    const wrong = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "000000" },
    });
    assert.equal(wrong.response.status, 401);
    assert.equal(hashOf(db, "crew.one"), "246810");

    const upgraded = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(upgraded.response.status, 200);
    const hash = hashOf(db, "crew.one");
    assert.match(hash, /^\$2[ab]\$12\$/);
    assert.equal(await bcrypt.compare("246810", hash), true);
    const second = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(second.response.status, 200);
    assert.equal(hashOf(db, "crew.one"), hash);

    const longSecret = `legacy-${"x".repeat(70)}`;
    assert.ok(longSecret.length > 72);
    db.prepare("UPDATE employees SET password_hash = ? WHERE username = ?").run(longSecret, "crew.one");
    const longLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: longSecret },
    });
    assert.equal(longLogin.response.status, 200);
    assert.equal(hashOf(db, "crew.one"), longSecret);
  } finally {
    await harness.close();
  }
});

test("a failed login does not rewrite an inactive worker's legacy PIN", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    db.prepare("UPDATE employees SET password_hash = ?, active = 0 WHERE username = ?").run("246810", "crew.one");
    const denied = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(denied.response.status, 401);
    assert.equal(hashOf(db, "crew.one"), "246810");
  } finally {
    await harness.close();
  }
});

test("an admin can change a legacy plaintext password without being reset", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const signedIn = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    db.prepare("UPDATE employees SET password_hash = ? WHERE username = ?").run("correct-horse", "office.admin");
    const changed = await request(base, "/api/admin/password", {
      method: "POST",
      token: signedIn.data.token,
      body: {
        currentPassword: "correct-horse",
        newPassword: "brand-new-pass",
        confirmPassword: "brand-new-pass",
      },
    });
    assert.equal(changed.response.status, 200);
    const hash = hashOf(db, "office.admin");
    assert.match(hash, /^\$2[ab]\$12\$/);
    assert.equal(await bcrypt.compare("brand-new-pass", hash), true);
    const stillIn = await request(base, "/api/me", { token: signedIn.data.token });
    assert.equal(stillIn.response.status, 200);
  } finally {
    await harness.close();
  }
});

test("a new crew login replaces that worker's older sessions, and two portal logins stay signed in", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const company = await openPortal(db, {
      companyName: "ZZ Portal Co",
      username: "zz.portal",
      pin: "135790",
      adminId: admin.id,
    });
    const otherCompany = await openPortal(db, {
      companyName: "ZZ Other Co",
      username: "zz.other",
      pin: "246810",
      adminId: admin.id,
    });

    const first = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const second = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    assert.equal((await request(base, "/api/me", { token: first.data.token })).response.status, 401);
    assert.equal((await request(base, "/api/me", { token: second.data.token })).response.status, 200);
    assert.equal((await request(base, "/api/me", { token: adminLogin.data.token })).response.status, 200);
    const logout = await request(base, "/api/logout", { method: "POST", token: second.data.token });
    assert.equal(logout.response.status, 200);
    assert.equal((await request(base, "/api/me", { token: second.data.token })).response.status, 401);

    const portalA = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "135790" },
    });
    const portalB = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "135790" },
    });
    const otherPortal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.other", pin: "246810" },
    });
    assert.equal((await request(base, "/api/portal/timesheets", { token: portalA.data.token })).response.status, 200);
    assert.equal((await request(base, "/api/portal/timesheets", { token: portalB.data.token })).response.status, 200);
    assert.equal((await request(base, "/api/portal/timesheets", { token: otherPortal.data.token })).response.status, 200);
    assert.equal(
      (await request(base, "/api/portal/logout", { method: "POST", token: portalB.data.token })).response.status,
      200,
    );
    assert.equal((await request(base, "/api/portal/timesheets", { token: portalA.data.token })).response.status, 200);
    assert.equal((await request(base, "/api/portal/timesheets", { token: portalB.data.token })).response.status, 401);
    assert.equal(company.id === otherCompany.id, false);
  } finally {
    await harness.close();
  }
});

test("five wrong portal PINs lock that company for 15 minutes and do not lock the crew", async () => {
  const harness = await start({ trustProxy: true });
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    await openPortal(db, {
      companyName: "ZZ Portal Co",
      username: "zz.portal",
      pin: "135790",
      adminId: admin.id,
    });
    const before = db.prepare("SELECT portal_pin_hash FROM companies WHERE portal_username = ?").get("zz.portal")
      .portal_pin_hash;

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, "/api/portal/login", {
        method: "POST",
        ip: "203.0.113.10",
        body: { username: "zz.portal", pin: "000000" },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 401, `attempt ${attempt}`);
    }
    const locked = await request(base, "/api/portal/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "zz.portal", pin: "135790" },
    });
    assert.equal(locked.response.status, 429);
    assert.match(locked.data.error, /Too many attempts/);
    assert.ok(Number(locked.response.headers.get("retry-after")) > 60);
    const crew = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.10",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(crew.response.status, 200);
    const keys = lockKeys(db).map((row) => `${row.subject_type}:${row.subject_key}`);
    assert.ok(keys.includes("account:portal:zz.portal"));
    assert.ok(keys.includes("client:portal:203.0.113.10"));
    assert.equal(keys.includes("account:zz.portal"), false);
    assert.equal(keys.includes("account:crew.one"), false);
    assert.equal(keys.includes("client:203.0.113.10"), false);
    assert.equal(
      db.prepare("SELECT portal_pin_hash FROM companies WHERE portal_username = ?").get("zz.portal").portal_pin_hash,
      before,
    );

    db.prepare("UPDATE lockouts SET locked_until = ?").run(new Date(Date.now() - 1000).toISOString());
    const again = await request(base, "/api/portal/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "zz.portal", pin: "135790" },
    });
    assert.equal(again.response.status, 200);
  } finally {
    await harness.close();
  }
});

test("a legacy company PIN upgrades on login, a wrong company PIN cannot approve, and a foreman's wrong action PINs share that lockout", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const project = createProject(db, { name: "ZZ Yard" });
    const company = await openPortal(db, {
      companyName: "ZZ Portal Co",
      username: "zz.portal",
      pin: "135790",
      adminId: admin.id,
    });
    db.prepare("UPDATE projects SET company_id = ? WHERE id = ?").run(company.id, project.id);
    db.prepare(
      "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?",
    ).run(project.id, "ZZ Foreman", worker.id);
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 6, 'no_location', 'no_location')`,
    ).run(crypto.randomUUID(), worker.id, project.id, `${monday}T15:00:00.000Z`, `${monday}T21:00:00.000Z`);
    db.prepare("UPDATE companies SET portal_pin_hash = ? WHERE id = ?").run("135790", company.id);

    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "135790" },
    });
    assert.equal(portal.response.status, 200);
    const pinHash = db.prepare("SELECT portal_pin_hash FROM companies WHERE id = ?").get(company.id).portal_pin_hash;
    assert.match(pinHash, /^\$2[ab]\$12\$/);
    assert.equal(await bcrypt.compare("135790", pinHash), true);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "Crew One" },
    });
    assert.equal(submitted.response.status, 201);
    const viewing = await request(base, "/api/portal/timesheets", { token: portal.data.token });
    assert.equal(viewing.response.status, 200);
    assert.equal(viewing.data.timesheets.length, 1);
    const companyWrongPin = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: portal.data.token,
      body: { pin: "000000" },
    });
    assert.equal(companyWrongPin.response.status, 400);
    assert.equal(companyWrongPin.data.error, "PIN is wrong.");
    const companyFlagWrongPin = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: portal.data.token,
      body: { pin: "000000", note: "Hours look short." },
    });
    assert.equal(companyFlagWrongPin.response.status, 400);
    assert.equal(
      db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at,
      null,
    );

    await addCompanyForeman(db, company.id, { name: "ZZ Foreman", pin: "222333" }, "test");
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "222333" },
    });
    assert.equal(foremanLogin.response.status, 200);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
        method: "POST",
        token: foremanLogin.data.token,
        body: { pin: "000000" },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 400, `attempt ${attempt}`);
      if (attempt === 5) assert.ok(Number(result.response.headers.get("retry-after")) > 60);
    }
    const still = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "222333" },
    });
    assert.equal(still.response.status, 429);
    assert.equal(
      db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at,
      null,
    );
    db.prepare("UPDATE lockouts SET locked_until = ?").run(new Date(Date.now() - 1000).toISOString());
    const fresh = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "222333" },
    });
    const approved = await request(base, `/api/portal/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: fresh.data.token,
      body: { pin: "222333" },
    });
    assert.equal(approved.response.status, 200);
  } finally {
    await harness.close();
  }
});

test("five wrong Approve passwords lock the admin login and do not change the password", async () => {
  const harness = await start({ trustProxy: true });
  const { db, base } = harness;
  try {
    await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, {
      username: "other.admin",
      name: "Other Admin",
      pin: "other-admin-pass",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "house.one", name: "House One", pin: "135790" });
    const project = createProject(db, { name: "ZZ Yard" });
    db.prepare(
      "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, in_house_foreman = 1 WHERE id = ?",
    ).run(project.id, "Office", worker.id);
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
       ) VALUES (?, ?, ?, ?, ?, 5, 'no_location', 'no_location')`,
    ).run(crypto.randomUUID(), worker.id, project.id, `${monday}T15:00:00.000Z`, `${monday}T20:00:00.000Z`);
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "house.one", pin: "135790" },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "House One" },
    });
    assert.equal(submitted.response.status, 201);
    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.10",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const before = hashOf(db, "office.admin");
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, `/api/admin/timesheets/${submitted.data.id}/approve`, {
        method: "POST",
        token: adminLogin.data.token,
        ip: "203.0.113.10",
        body: { password: `wrong-horse-${attempt}` },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 400, `attempt ${attempt}`);
    }
    const stillWrong = await request(base, `/api/admin/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: adminLogin.data.token,
      ip: "203.0.113.10",
      body: { password: "correct-horse" },
    });
    assert.equal(stillWrong.response.status, 429);
    assert.ok(Number(stillWrong.response.headers.get("retry-after")) > 60);
    const lockedLogin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    assert.equal(lockedLogin.response.status, 429);
    const otherAdmin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.20",
      body: { username: "other.admin", pin: "other-admin-pass" },
    });
    assert.equal(otherAdmin.response.status, 200);
    assert.equal(hashOf(db, "office.admin"), before);
    assert.equal(
      db.prepare("SELECT approved_at FROM timesheets WHERE id = ?").get(submitted.data.id).approved_at,
      null,
    );
    db.prepare("UPDATE lockouts SET locked_until = ?").run(new Date(Date.now() - 1000).toISOString());
    const approved = await request(base, `/api/admin/timesheets/${submitted.data.id}/approve`, {
      method: "POST",
      token: adminLogin.data.token,
      ip: "203.0.113.10",
      body: { password: "correct-horse" },
    });
    assert.equal(approved.response.status, 200);
    assert.equal(await bcrypt.compare("correct-horse", hashOf(db, "office.admin")), true);
  } finally {
    await harness.close();
  }
});

test("lockouts use the proxy client address, not a spoofed forwarded address", async () => {
  const harness = await start({ trustProxy: true });
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    for (const username of ["missing.a", "missing.b", "missing.c", "missing.d", "missing.e"]) {
      const result = await request(base, "/api/login", {
        method: "POST",
        ip: "198.51.100.50, 203.0.113.77",
        body: { username, pin: "246810" },
      });
      assert.equal(result.response.status, username === "missing.e" ? 429 : 401);
    }
    const keys = lockKeys(db);
    assert.deepEqual(
      keys.filter((row) => row.subject_type === "client").map((row) => row.subject_key),
      ["203.0.113.77"],
    );
    const spoofed = await request(base, "/api/login", {
      method: "POST",
      ip: "198.51.100.50",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(spoofed.response.status, 200);
    const real = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.77",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(real.response.status, 429);
  } finally {
    await harness.close();
  }
});

test("a forwarded address is ignored unless the proxy is trusted", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, "/api/login", {
        method: "POST",
        ip: "203.0.113.10",
        body: { username: "crew.one", pin: "000000" },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 401);
    }
    const keys = lockKeys(db).filter((row) => row.subject_type === "client").map((row) => row.subject_key);
    assert.deepEqual(keys, ["127.0.0.1"]);
  } finally {
    await harness.close();
  }
});

test("responses keep the basic browser security headers", async () => {
  const harness = await start();
  const { base } = harness;
  try {
    const page = await request(base, "/");
    assert.equal(page.response.status, 200);
    assert.equal(page.response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.response.headers.get("x-frame-options"), "DENY");
    assert.equal(page.response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.match(page.response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  } finally {
    await harness.close();
  }
});
