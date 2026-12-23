process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { decryptString } from "../server/field-crypto.js";
import { NOT_VIEWABLE } from "../server/pin-store.js";
import { isTrivialPin, randomPin } from "../public/shared/pin.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-pin-"));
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

async function login(base, username, pin, extra = {}) {
  return request(base, "/api/login", { method: "POST", body: { username, pin, ...extra } });
}

test("random PINs are 6 digits and skip trivial patterns", () => {
  assert.equal(isTrivialPin("111111"), true);
  assert.equal(isTrivialPin("00000000"), true);
  assert.equal(isTrivialPin("123456"), true);
  assert.equal(isTrivialPin("654321"), true);
  assert.equal(isTrivialPin("012345"), true);
  assert.equal(isTrivialPin("987654"), true);
  assert.equal(isTrivialPin("1234567"), true);
  assert.equal(isTrivialPin("12345678"), true);
  assert.equal(isTrivialPin("87654321"), true);
  assert.equal(isTrivialPin("135792"), false);
  assert.equal(isTrivialPin("123457"), false);
  assert.equal(isTrivialPin("901234"), false);
  assert.equal(isTrivialPin("12345"), false);
  const seen = new Set();
  for (let index = 0; index < 200; index += 1) {
    const pin = randomPin();
    assert.match(pin, /^\d{6}$/);
    assert.equal(isTrivialPin(pin), false);
    seen.add(pin);
  }
  assert.ok(seen.size > 1);
});

test("a new worker PIN is encrypted, admins can reveal it, and others cannot", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "superadmin",
    });
    const other = await createEmployee(db, {
      username: "other.admin",
      name: "ZZ Other Admin",
      pin: "correct-horse",
      role: "admin",
    });
    assert.equal(db.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(admin.id).pin_ciphertext, null);
    const company = createCompany(db, { name: "ZZ Pin Co", ownerId: admin.id }, "test");
    const adminLogin = await login(base, "office.admin", "correct-horse");
    const otherLogin = await login(base, "other.admin", "correct-horse");
    const created = await request(base, "/api/admin/employees", {
      method: "POST",
      token: adminLogin.data.token,
      body: {
        name: "ZZ Crew",
        username: "zz.crew",
        pin: "135792",
        companyId: company.id,
        hourlyRate: 20,
        active: true,
      },
    });
    assert.equal(created.response.status, 201);
    const stored = db.prepare("SELECT password_hash, pin_ciphertext FROM employees WHERE username = ?").get("zz.crew");
    assert.match(stored.password_hash, /^\$2[ab]\$/);
    assert.equal(await bcrypt.compare("135792", stored.password_hash), true);
    assert.equal(stored.pin_ciphertext.includes("135792"), false);
    assert.equal(decryptString(stored.pin_ciphertext), "135792");
    assert.equal(created.data.pin, undefined);

    const workerLogin = await login(base, "zz.crew", "135792");
    assert.equal(workerLogin.response.status, 200);
    const revealed = await request(base, `/api/admin/employees/${created.data.id}/pin/reveal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.viewable, true);
    assert.equal(revealed.data.pin, "135792");
    const audit = db
      .prepare("SELECT actor, action, after_json FROM admin_audit WHERE action = 'pin.reveal' AND target_id = ?")
      .get(created.data.id);
    assert.equal(audit.actor, "ZZ Office (office.admin)");
    assert.equal(audit.action, "pin.reveal");
    assert.match(audit.after_json, /ZZ Crew/);
    assert.equal(audit.after_json.includes("135792"), false);

    const denied = await request(base, `/api/admin/employees/${created.data.id}/pin/reveal`, {
      method: "POST",
      token: workerLogin.data.token,
      body: {},
    });
    assert.equal(denied.response.status, 403);

    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "246813", active: true },
    });
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { name: "ZZ Foreman", pin: "135791" },
    });
    assert.equal(foreman.response.status, 201);
    const companyCipher = db.prepare("SELECT portal_pin_ciphertext FROM companies WHERE id = ?").get(company.id)
      .portal_pin_ciphertext;
    const foremanCipher = db.prepare("SELECT pin_ciphertext FROM company_foremen WHERE id = ?").get(foreman.data.id)
      .pin_ciphertext;
    assert.equal(decryptString(companyCipher), "246813");
    assert.equal(decryptString(foremanCipher), "135791");

    const companyShown = await request(base, `/api/admin/companies/${company.id}/portal/pin/reveal`, {
      method: "POST",
      token: otherLogin.data.token,
      body: {},
    });
    const foremanShown = await request(base, `/api/admin/companies/${company.id}/foremen/${foreman.data.id}/pin/reveal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(companyShown.data.pin, "246813");
    assert.equal(foremanShown.data.pin, "135791");

    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "246813" },
    });
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "135791" },
    });
    for (const token of [workerLogin.data.token, portal.data.token, foremanLogin.data.token]) {
      for (const urlPath of [
        `/api/admin/employees/${created.data.id}/pin/reveal`,
        `/api/admin/companies/${company.id}/portal/pin/reveal`,
        `/api/admin/companies/${company.id}/foremen/${foreman.data.id}/pin/reveal`,
      ]) {
        const blocked = await request(base, urlPath, { method: "POST", token, body: {} });
        assert.equal(blocked.response.status, 403, urlPath);
        assert.equal(blocked.data.pin, undefined);
      }
    }
  } finally {
    await harness.close();
  }
});

test("deactivating erases the encrypted PIN and reactivating issues a new one", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const company = createCompany(db, { name: "ZZ Pin Co", ownerId: admin.id }, "test");
    const worker = await createEmployee(db, {
      username: "zz.crew",
      name: "ZZ Crew",
      pin: "135792",
      companyId: company.id,
    });
    const adminLogin = await login(base, "office.admin", "correct-horse");
    assert.equal(decryptString(db.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(worker.id).pin_ciphertext), "135792");

    const off = await request(base, `/api/admin/employees/${worker.id}/deactivate`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(off.response.status, 200);
    assert.equal(db.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(worker.id).pin_ciphertext, null);
    assert.equal((await login(base, "zz.crew", "135792")).response.status, 401);

    const on = await request(base, `/api/admin/employees/${worker.id}/reactivate`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(on.response.status, 200);
    assert.match(on.data.pin, /^\d{6}$/);
    assert.notEqual(on.data.pin, "135792");
    assert.equal(decryptString(db.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(worker.id).pin_ciphertext), on.data.pin);
    assert.equal((await login(base, "zz.crew", "135792")).response.status, 401);
    assert.equal((await login(base, "zz.crew", on.data.pin)).response.status, 200);

    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "246813", active: true },
    });
    const added = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { name: "ZZ Foreman", pin: "135791" },
    });
    const closed = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "", active: false },
    });
    assert.equal(closed.response.status, 200);
    assert.equal(db.prepare("SELECT portal_pin_ciphertext FROM companies WHERE id = ?").get(company.id).portal_pin_ciphertext, null);
    const removed = await request(base, `/api/admin/companies/${company.id}/foremen/${added.data.id}/remove`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(removed.response.status, 200);
    assert.equal(db.prepare("SELECT pin_ciphertext FROM company_foremen WHERE id = ?").get(added.data.id).pin_ciphertext, null);

    const reopened = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "", active: true },
    });
    assert.equal(reopened.response.status, 200);
    assert.match(reopened.data.pin, /^\d{6}$/);
    assert.notEqual(reopened.data.pin, "246813");
    assert.equal(
      (await request(base, "/api/portal/login", { method: "POST", body: { username: "zz.portal", pin: "246813" } })).response.status,
      401,
    );
    assert.equal(
      (await request(base, "/api/portal/login", { method: "POST", body: { username: "zz.portal", pin: reopened.data.pin } })).response.status,
      200,
    );

    const revived = await request(base, `/api/admin/companies/${company.id}/foremen/${added.data.id}/reactivate`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(revived.response.status, 200);
    assert.match(revived.data.pin, /^\d{6}$/);
    assert.notEqual(revived.data.pin, "135791");
    assert.equal(
      (await request(base, "/api/portal/login", {
        method: "POST",
        body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "135791" },
      })).response.status,
      401,
    );
    assert.equal(
      (await request(base, "/api/portal/login", {
        method: "POST",
        body: { username: "zz.portal", foreman: "ZZ Foreman", pin: revived.data.pin },
      })).response.status,
      200,
    );
  } finally {
    await harness.close();
  }
});

test("saving a company PIN with Login off returns 400 and does not drop the PIN", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    const company = createCompany(db, { name: "ZZ Pin Co", ownerId: admin.id }, "test");
    const adminLogin = await login(base, "office.admin", "correct-horse");
    const blocked = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "246813", active: false },
    });
    assert.equal(blocked.response.status, 400);
    assert.equal(blocked.data.error, "Login is off; turn Login on to save this PIN.");
    const row = db.prepare("SELECT portal_active, portal_pin_hash, portal_pin_ciphertext FROM companies WHERE id = ?").get(company.id);
    assert.equal(row.portal_active, 0);
    assert.equal(row.portal_pin_hash, null);
    assert.equal(row.portal_pin_ciphertext, null);

    const saved = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "246813", active: true },
    });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.data.active, true);
    assert.equal(decryptString(db.prepare("SELECT portal_pin_ciphertext FROM companies WHERE id = ?").get(company.id).portal_pin_ciphertext), "246813");
    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "246813" },
    });
    assert.equal(portal.response.status, 200);

    const stillOn = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "135792", active: false },
    });
    assert.equal(stillOn.response.status, 400);
    assert.equal(stillOn.data.error, "Login is off; turn Login on to save this PIN.");
    assert.equal(
      (await request(base, "/api/portal/login", { method: "POST", body: { username: "zz.portal", pin: "246813" } })).response.status,
      200,
    );
    assert.equal(
      (await request(base, "/api/portal/login", { method: "POST", body: { username: "zz.portal", pin: "135792" } })).response.status,
      401,
    );
  } finally {
    await harness.close();
  }
});

test("a person can change their own PIN, and a hash-only PIN still signs in", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, {
      username: "viewer.admin",
      name: "ZZ Viewer",
      pin: "correct-horse",
      role: "admin",
    });
    const company = createCompany(db, { name: "ZZ Pin Co", ownerId: admin.id }, "test");
    const worker = await createEmployee(db, {
      username: "zz.crew",
      name: "ZZ Crew",
      pin: "135792",
      companyId: company.id,
    });
    const legacyId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at, pin_ciphertext)
       VALUES (?, 'zz.legacy', 'ZZ Legacy', ?, 'employee', 1, ?, NULL)`,
    ).run(legacyId, await bcrypt.hash("246810", 4), new Date().toISOString());
    assert.equal((await login(base, "zz.legacy", "246810")).response.status, 200);

    const adminLogin = await login(base, "office.admin", "correct-horse");
    const viewerLogin = await login(base, "viewer.admin", "correct-horse");
    const legacyReveal = await request(base, `/api/admin/employees/${legacyId}/pin/reveal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: {},
    });
    assert.equal(legacyReveal.data.viewable, false);
    assert.equal(legacyReveal.data.message, NOT_VIEWABLE);
    assert.equal((await login(base, "zz.legacy", "246810")).response.status, 200);

    const workerLogin = await login(base, "zz.crew", "135792");
    const wrong = await request(base, "/api/pin", {
      method: "POST",
      token: workerLogin.data.token,
      body: { currentPin: "000111", newPin: "135791", repeatPin: "135791" },
    });
    assert.equal(wrong.response.status, 400);
    assert.equal(wrong.data.error, "Current PIN is wrong.");
    assert.equal(await bcrypt.compare("135792", db.prepare("SELECT password_hash FROM employees WHERE id = ?").get(worker.id).password_hash), true);

    const mismatch = await request(base, "/api/pin", {
      method: "POST",
      token: workerLogin.data.token,
      body: { currentPin: "135792", newPin: "135791", repeatPin: "246813" },
    });
    assert.equal(mismatch.response.status, 400);
    assert.equal(mismatch.data.error, "New PIN and repeat PIN do not match.");

    const trivial = await request(base, "/api/pin", {
      method: "POST",
      token: workerLogin.data.token,
      body: { currentPin: "135792", newPin: "123456", repeatPin: "123456" },
    });
    assert.equal(trivial.response.status, 400);
    assert.equal(trivial.data.error, "Choose a PIN that is not too easy to guess.");

    const same = await request(base, "/api/pin", {
      method: "POST",
      token: workerLogin.data.token,
      body: { currentPin: "135792", newPin: "135792", repeatPin: "135792" },
    });
    assert.equal(same.response.status, 400);
    assert.equal(same.data.error, "Choose a new PIN that is different from the current one.");

    const changed = await request(base, "/api/pin", {
      method: "POST",
      token: workerLogin.data.token,
      body: { currentPin: "135792", newPin: "135791", repeatPin: "135791" },
    });
    assert.equal(changed.response.status, 200);
    assert.equal(changed.data.message, "PIN changed.");
    assert.equal(decryptString(db.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(worker.id).pin_ciphertext), "135791");
    const stillIn = await request(base, "/api/me", { token: workerLogin.data.token });
    assert.equal(stillIn.response.status, 200);
    assert.equal((await login(base, "zz.crew", "135792")).response.status, 401);
    const freshWorker = await login(base, "zz.crew", "135791");
    assert.equal(freshWorker.response.status, 200);

    const officeBox = await request(base, "/api/admin/mailbox", { token: adminLogin.data.token });
    const viewerBox = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.equal(officeBox.response.status, 200);
    assert.equal(viewerBox.data.items[0].id, officeBox.data.items[0].id);
    const notice = officeBox.data.items.find((item) => item.kind === "pin");
    assert.equal(notice.name, "ZZ Crew");
    assert.equal(notice.role, "Worker");
    assert.equal(notice.companyName, "ZZ Pin Co");
    assert.equal(notice.pin, "135791");
    const crewBox = await request(base, "/api/admin/mailbox", { token: freshWorker.data.token });
    assert.equal(crewBox.response.status, 403);
    const changeAudit = db.prepare("SELECT after_json FROM admin_audit WHERE action = 'pin.change' AND target_id = ?").get(worker.id);
    assert.equal(changeAudit.after_json.includes("135791"), false);

    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { username: "zz.portal", pin: "246813", active: true },
    });
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { name: "ZZ Foreman", pin: "482916" },
    });
    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", pin: "246813" },
    });
    const companyChanged = await request(base, "/api/portal/pin", {
      method: "POST",
      token: portal.data.token,
      body: { currentPin: "246813", newPin: "135790", repeatPin: "135790" },
    });
    assert.equal(companyChanged.response.status, 200);
    assert.equal(
      (await request(base, "/api/portal/login", { method: "POST", body: { username: "zz.portal", pin: "135790" } })).response.status,
      200,
    );
    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "482916" },
    });
    const foremanChanged = await request(base, "/api/portal/pin", {
      method: "POST",
      token: foremanLogin.data.token,
      body: { currentPin: "482916", newPin: "135793", repeatPin: "135793" },
    });
    assert.equal(foremanChanged.response.status, 200);
    assert.equal(
      (await request(base, "/api/portal/login", {
        method: "POST",
        body: { username: "zz.portal", foreman: "ZZ Foreman", pin: "135793" },
      })).response.status,
      200,
    );
    const box = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    const notes = box.data.items.filter((item) => item.kind === "pin");
    assert.equal(notes.some((item) => item.role === "Company login" && item.pin === "135790" && item.companyName === "ZZ Pin Co"), true);
    assert.equal(notes.some((item) => item.role === "Foreman" && item.name === "ZZ Foreman" && item.pin === "135793"), true);

    const reset = await request(base, `/api/admin/employees/${worker.id}/pin`, {
      method: "POST",
      token: adminLogin.data.token,
      body: { pin: "246810" },
    });
    assert.equal(reset.response.status, 200);
    assert.equal((await login(base, "zz.crew", "246810")).response.status, 200);
    assert.equal((await login(base, "zz.crew", "135791")).response.status, 401);
  } finally {
    await harness.close();
  }
});

test("five wrong current PINs lock the change the same way login does", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    await createEmployee(db, { username: "zz.crew", name: "ZZ Crew", pin: "135792" });
    const workerLogin = await login(base, "zz.crew", "135792");
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const result = await request(base, "/api/pin", {
        method: "POST",
        token: workerLogin.data.token,
        body: { currentPin: "000111", newPin: "135791", repeatPin: "135791" },
      });
      assert.equal(result.response.status, attempt === 5 ? 429 : 400, `attempt ${attempt}`);
    }
    const locked = await request(base, "/api/pin", {
      method: "POST",
      token: workerLogin.data.token,
      body: { currentPin: "135792", newPin: "135791", repeatPin: "135791" },
    });
    assert.equal(locked.response.status, 429);
    assert.match(locked.data.error, /Too many attempts/);
    assert.equal((await login(base, "zz.crew", "135792")).response.status, 429);
  } finally {
    await harness.close();
  }
});

test("opening the database twice keeps pin columns and does not clear a stored PIN", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-pin-migrate-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const worker = await createEmployee(db, { username: "zz.crew", name: "ZZ Crew", pin: "135792" });
  const stored = db.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(worker.id).pin_ciphertext;
  db.close();
  const again = openDatabase(dbPath);
  try {
    const columns = again.prepare("PRAGMA table_info(employees)").all().map((column) => column.name);
    assert.ok(columns.includes("pin_ciphertext"));
    assert.ok(again.prepare("PRAGMA table_info(companies)").all().some((column) => column.name === "portal_pin_ciphertext"));
    assert.ok(again.prepare("PRAGMA table_info(company_foremen)").all().some((column) => column.name === "pin_ciphertext"));
    assert.ok(again.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pin_notices'").get());
    assert.equal(again.prepare("SELECT pin_ciphertext FROM employees WHERE id = ?").get(worker.id).pin_ciphertext, stored);
    assert.equal(decryptString(stored), "135792");
  } finally {
    again.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
