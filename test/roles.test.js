process.env.FIELD_ENCRYPTION_KEY = "ef".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import Database from "better-sqlite3";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { hashToken } from "../server/auth.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { todayChicago, weekEndingForInstant, weekStartMonday } from "../server/time.js";

const SUPER_ERROR = "Super admin access required.";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-roles-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    dir,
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

test("startup migration upgrades p.mireles to super admin and leaves other admins unchanged", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-roles-migrate-"));
  const dbPath = path.join(dir, "legacy.sqlite");
  const legacy = new Database(dbPath);
  const passwordHash = await bcrypt.hash("correct-horse", 4);
  const now = new Date().toISOString();
  const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const patrickId = crypto.randomUUID();
  const token = "legacy-session-token-0123456789abcdef";
  legacy.exec(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('employee', 'admin')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL
    );
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );
  `);
  const insert = legacy.prepare(
    `INSERT INTO employees (id, username, display_name, password_hash, role, active, created_at)
     VALUES (?, ?, ?, ?, 'admin', 1, ?)`,
  );
  insert.run(patrickId, "p.mireles", "Patrick Mireles", passwordHash, now);
  insert.run(crypto.randomUUID(), "k.posadas", "Kevin Posadas", passwordHash, now);
  insert.run(crypto.randomUUID(), "v.gonzalez", "Victor Gonzalez", passwordHash, now);
  insert.run(crypto.randomUUID(), "t.do", "T Do", passwordHash, now);
  legacy
    .prepare(
      `INSERT INTO sessions (id, token_hash, employee_id, created_at, expires_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    )
    .run(crypto.randomUUID(), hashToken(token), patrickId, now, expires);
  legacy.close();

  const first = openDatabase(dbPath);
  try {
    assert.equal(first.prepare("SELECT role FROM employees WHERE username = 'p.mireles'").get().role, "superadmin");
    assert.equal(first.prepare("SELECT role FROM employees WHERE username = 'k.posadas'").get().role, "admin");
    assert.equal(first.prepare("SELECT role FROM employees WHERE username = 'v.gonzalez'").get().role, "admin");
    assert.equal(first.prepare("SELECT role FROM employees WHERE username = 't.do'").get().role, "admin");
    const session = first.prepare("SELECT revoked_at FROM sessions WHERE token_hash = ?").get(hashToken(token));
    assert.equal(session.revoked_at, null);
  } finally {
    first.close();
  }

  const second = openDatabase(dbPath);
  try {
    assert.equal(second.prepare("SELECT role FROM employees WHERE username = 'p.mireles'").get().role, "superadmin");
    assert.equal(second.prepare("SELECT role FROM employees WHERE username = 'k.posadas'").get().role, "admin");
    const app = createApp(second);
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const me = await request(base, "/api/me", { token });
      assert.equal(me.response.status, 200);
      assert.equal(me.data.role, "superadmin");
      const invoice = await request(base, "/api/admin/invoice", { token });
      assert.equal(invoice.response.status, 200);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    second.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("super admin can use invoice, CSV, rates, password change, and regular admin routes", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const superAdmin = await createEmployee(db, {
      username: "p.mireles",
      name: "Patrick Mireles",
      pin: "correct-horse",
      role: "admin",
    });
    assert.equal(db.prepare("SELECT role FROM employees WHERE id = ?").get(superAdmin.id).role, "superadmin");
    const worker = await createEmployee(db, { username: "zz.worker", name: "ZZ Worker", pin: "246810" });
    const company = createCompany(db, { name: "ZZ Role Co", ownerId: superAdmin.id, city: "Dallas" }, "test");
    createProject(db, { name: "ZZ Role Site", ownerId: superAdmin.id, companyId: company.id });

    const signedIn = await login(base, "p.mireles", "correct-horse");
    assert.equal(signedIn.response.status, 200);
    assert.equal(signedIn.data.employee.role, "superadmin");
    const token = signedIn.data.token;

    const me = await request(base, "/api/me", { token });
    assert.equal(me.data.role, "superadmin");
    for (const urlPath of ["/api/admin/out", "/api/admin/roster", "/api/admin/companies?scope=all", "/api/admin/activity", "/api/admin/week"]) {
      const page = await request(base, urlPath, { token });
      assert.equal(page.response.status, 200, urlPath);
    }

    const invoice = await request(base, `/api/admin/invoice?weekEnding=${weekEndingForInstant(new Date())}`, { token });
    assert.equal(invoice.response.status, 200);
    assert.ok(invoice.data.weekEnding);
    const csv = await request(base, `/api/admin/invoice.csv?weekEnding=${weekEndingForInstant(new Date())}`, { token });
    assert.equal(csv.response.status, 200);
    assert.match(csv.response.headers.get("content-type") || "", /text\/csv/);

    const rate = await request(base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token,
      body: { hourlyRate: 21.5 },
    });
    assert.equal(rate.response.status, 200);
    assert.equal(rate.data.hourlyRate, 21.5);

    const billed = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { billRates: [{ trade: "Journeyman", rate: 55 }] },
    });
    assert.equal(billed.response.status, 200, billed.data?.error || billed.text);
    db.prepare("UPDATE employees SET trade = ? WHERE id = ?").run("Journeyman", worker.id);

    const changed = await request(base, "/api/admin/password", {
      method: "POST",
      token,
      body: {
        currentPassword: "correct-horse",
        newPassword: "brand-new-pass",
        confirmPassword: "brand-new-pass",
      },
    });
    assert.equal(changed.response.status, 200, changed.data?.error || changed.text);
    const again = await login(base, "p.mireles", "brand-new-pass");
    assert.equal(again.response.status, 200);
    assert.equal(again.data.employee.role, "superadmin");
    const stillInvoice = await request(base, "/api/admin/invoice", { token: again.data.token });
    assert.equal(stillInvoice.response.status, 200);

    const doomed = createCompany(db, { name: "ZZ Super Delete Co", ownerId: superAdmin.id }, "test");
    const deleted = await request(base, `/api/admin/companies/${doomed.id}/delete`, {
      method: "POST",
      token: again.data.token,
      body: { confirm: true },
    });
    assert.equal(deleted.response.status, 200, deleted.data?.error || deleted.text);
    assert.equal(db.prepare("SELECT id FROM companies WHERE id = ?").get(doomed.id), undefined);
  } finally {
    await harness.close();
  }
});

test("regular admin keeps day-to-day access and is blocked from invoice and rate writes", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const owner = await createEmployee(db, {
      username: "p.mireles",
      name: "Patrick Mireles",
      pin: "correct-horse",
      role: "admin",
    });
    const regular = await createEmployee(db, {
      username: "k.posadas",
      name: "Kevin Posadas",
      pin: "correct-horse",
      role: "admin",
    });
    assert.equal(db.prepare("SELECT role FROM employees WHERE id = ?").get(regular.id).role, "admin");
    const worker = await createEmployee(db, {
      username: "zz.worker",
      name: "ZZ Worker",
      pin: "246810",
      hourlyRate: 18,
      effectiveDate: "2026-01-01",
    });
    const company = createCompany(
      db,
      { name: "ZZ Role Co", ownerId: owner.id, city: "Dallas", billRates: [{ trade: "Journeyman", rate: 50 }] },
      "test",
    );
    const site = createProject(db, { name: "ZZ Role Site", ownerId: owner.id, companyId: company.id });

    const signedIn = await login(base, "k.posadas", "correct-horse");
    assert.equal(signedIn.response.status, 200);
    assert.equal(signedIn.data.employee.role, "admin");
    const token = signedIn.data.token;

    for (const urlPath of [
      "/api/admin/out",
      "/api/admin/roster",
      "/api/admin/companies?scope=all",
      "/api/admin/activity",
      "/api/admin/week",
      "/api/admin/applicants",
    ]) {
      const page = await request(base, urlPath, { token });
      assert.equal(page.response.status, 200, urlPath);
    }

    const invoice = await request(base, "/api/admin/invoice", { token });
    assert.equal(invoice.response.status, 403);
    assert.equal(invoice.data.error, SUPER_ERROR);
    const csv = await request(base, "/api/admin/invoice.csv", { token });
    assert.equal(csv.response.status, 403);
    assert.equal(csv.data.error, SUPER_ERROR);

    const pay = await request(base, `/api/admin/employees/${worker.id}/pay-rate`, {
      method: "POST",
      token,
      body: { hourlyRate: 22 },
    });
    assert.equal(pay.response.status, 403);
    assert.equal(pay.data.error, SUPER_ERROR);

    const createdWithRate = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "Rate Blocked", username: "rate.blocked", pin: "246811", hourlyRate: 19 },
    });
    assert.equal(createdWithRate.response.status, 403);
    assert.equal(createdWithRate.data.error, SUPER_ERROR);

    const created = await request(base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "No Rate Worker", username: "no.rate.worker", pin: "246812", phone: "214-555-0100" },
    });
    assert.equal(created.response.status, 201, created.data?.error || created.text);
    assert.equal(created.data.hourlyRate, null);

    const trade = await request(base, `/api/admin/employees/${created.data.id}/trade`, {
      method: "POST",
      token,
      body: { trade: "Welding" },
    });
    assert.equal(trade.response.status, 200, trade.data?.error || trade.text);

    const placedSame = await request(base, `/api/admin/employees/${worker.id}/place`, {
      method: "POST",
      token,
      body: { companyId: company.id, projectId: site.id, hourlyRate: 18 },
    });
    assert.equal(placedSame.response.status, 200, placedSame.data?.error || placedSame.text);

    const placedChange = await request(base, `/api/admin/employees/${worker.id}/place`, {
      method: "POST",
      token,
      body: { companyId: company.id, projectId: site.id, hourlyRate: 25 },
    });
    assert.equal(placedChange.response.status, 403);
    assert.equal(placedChange.data.error, SUPER_ERROR);

    const companyNoRates = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "ZZ Day Co", city: "Fort Worth", ownerId: regular.id },
    });
    assert.equal(companyNoRates.response.status, 201, companyNoRates.data?.error || companyNoRates.text);

    const companyWithRates = await request(base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "ZZ Rate Co", ownerId: regular.id, billRates: [{ trade: "Helper", rate: 30 }] },
    });
    assert.equal(companyWithRates.response.status, 403);
    assert.equal(companyWithRates.data.error, SUPER_ERROR);

    const rename = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { city: "Austin" },
    });
    assert.equal(rename.response.status, 200, rename.data?.error || rename.text);
    assert.equal(rename.data.city, "Austin");

    const sameRates = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { billRates: [{ trade: "Journeyman", rate: 50 }] },
    });
    assert.equal(sameRates.response.status, 200, sameRates.data?.error || sameRates.text);

    const changedRates = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { billRates: [{ trade: "Journeyman", rate: 60 }] },
    });
    assert.equal(changedRates.response.status, 403);
    assert.equal(changedRates.data.error, SUPER_ERROR);

    const siteCreated = await request(base, "/api/admin/projects", {
      method: "POST",
      token,
      body: { companyId: company.id, name: "ZZ Extra Site" },
    });
    assert.equal(siteCreated.response.status, 201, siteCreated.data?.error || siteCreated.text);

    const deleted = await request(base, `/api/admin/companies/${companyNoRates.data.id}/delete`, {
      method: "POST",
      token,
      body: { confirm: true },
    });
    assert.equal(deleted.response.status, 200, deleted.data?.error || deleted.text);
    assert.equal(db.prepare("SELECT id FROM companies WHERE id = ?").get(companyNoRates.data.id), undefined);

    const password = await request(base, "/api/admin/password", {
      method: "POST",
      token,
      body: {
        currentPassword: "correct-horse",
        newPassword: "regular-new-pass",
        confirmPassword: "regular-new-pass",
      },
    });
    assert.equal(password.response.status, 200, password.data?.error || password.text);
  } finally {
    await harness.close();
  }
});

test("invoice uses company trade bill rates saved by a super admin", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const superAdmin = await createEmployee(db, {
      username: "p.mireles",
      name: "Patrick Mireles",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, {
      username: "zz.worker",
      name: "ZZ Worker",
      pin: "246810",
      hourlyRate: 20,
      effectiveDate: "2026-01-01",
    });
    db.prepare("UPDATE employees SET trade = ? WHERE id = ?").run("Journeyman", worker.id);
    const company = createCompany(db, { name: "ZZ Bill Co", ownerId: superAdmin.id }, "test");
    const site = createProject(db, { name: "ZZ Bill Site", ownerId: superAdmin.id, companyId: company.id });
    const weekEnding = weekEndingForInstant(new Date());
    const monday = weekStartMonday(weekEnding);
    const day = todayChicago();
    const clockIn = `${day}T14:00:00.000Z`;
    const clockOut = `${day}T22:00:00.000Z`;
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours,
         in_status, in_lat, in_lng, in_accuracy, in_captured_at,
         out_status, out_lat, out_lng, out_accuracy, out_captured_at
       ) VALUES (?, ?, ?, ?, ?, 8, 'captured', 32.7, -96.8, 12, ?, 'captured', 32.7, -96.8, 12, ?)`,
    ).run(crypto.randomUUID(), worker.id, site.id, clockIn, clockOut, clockIn, clockOut);

    const signedIn = await login(base, "p.mireles", "correct-horse");
    const token = signedIn.data.token;
    const before = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token });
    assert.equal(before.response.status, 200);
    const beforeLine = before.data.companies[0].projects[0].workers[0];
    assert.equal(beforeLine.billRate, null);

    const saved = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { billRates: [{ trade: "Journeyman", rate: 55 }] },
    });
    assert.equal(saved.response.status, 200, saved.data?.error || saved.text);

    const after = await request(base, `/api/admin/invoice?weekEnding=${weekEnding}`, { token });
    assert.equal(after.response.status, 200);
    const line = after.data.companies[0].projects[0].workers[0];
    assert.equal(line.billRate, 55);
    assert.equal(line.lineTotal, 440);
    assert.equal(monday <= day && day <= weekEnding, true);
  } finally {
    await harness.close();
  }
});

test("admin dashboard script treats super admin as an office admin and hides invoice for others", async () => {
  const harness = await start();
  try {
    const script = await request(harness.base, "/dashboard.js");
    assert.match(script.text, /isOfficeAdmin/);
    assert.match(script.text, /isSuperAdmin/);
    assert.match(script.text, /tab-invoice/);
    assert.match(script.text, /#invoice/);
    const page = await request(harness.base, "/admin");
    assert.match(page.text, /id="tab-invoice"/);
  } finally {
    await harness.close();
  }
});
