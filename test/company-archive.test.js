import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject, setWorkerAssignment } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-company-archive-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const uploadDir = path.join(dir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });
  const app = createApp(db, { uploadDir });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return {
    db,
    dir,
    uploadDir,
    dbPath: path.join(dir, "app.sqlite"),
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

async function login(base, username, password) {
  const result = await request(base, "/api/login", {
    method: "POST",
    body: { username, pin: password },
  });
  assert.equal(result.response.status, 200, result.data.error);
  return result.data.token;
}

test("archive hides a company, blocks portal login, keeps records, and unarchive restores it", async () => {
  const harness = await start();
  try {
    const admin = await createEmployee(harness.db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(harness.db, {
      username: "zz.worker",
      name: "ZZ Worker",
      pin: "246810",
    });
    const live = createCompany(harness.db, { name: "ZZ Live Co", ownerId: admin.id }, "test");
    const parked = createCompany(harness.db, { name: "ZZ Parked Co", ownerId: admin.id, active: false }, "test");
    const site = createProject(harness.db, { name: "ZZ Parked Yard", ownerId: admin.id, companyId: parked.id });
    setWorkerAssignment(
      harness.db,
      worker.id,
      { projectId: site.id, foreman: "ZZ Foreman", inHouseForeman: false },
      "test",
    );
    harness.db.prepare("UPDATE employees SET company_id = ? WHERE id = ?").run(parked.id, worker.id);
    await setCompanyPortal(harness.db, parked.id, { username: "zz.parked", pin: "246813", active: true }, "test");
    await addCompanyForeman(harness.db, parked.id, { name: "ZZ Foreman", pin: "135791" }, "test");
    const sheetId = crypto.randomUUID();
    harness.db
      .prepare(
        `INSERT INTO timesheets (
           id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
           date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
         ) VALUES (?, ?, ?, '2026-12-13', 'ZZ Foreman', '', 'ZZ Foreman', '2026-12-13',
           '2026-12-13', 6.5, 0, 6.5, '[]', '2026-12-09T20:30:00.000Z')`,
      )
      .run(sheetId, worker.id, site.id);
    const storedName = `${crypto.randomUUID()}.pdf`;
    fs.writeFileSync(path.join(harness.uploadDir, storedName), "%PDF-1.4 test");
    harness.db
      .prepare(
        `INSERT INTO company_attachments (
           id, company_id, stored_name, original_name, content_type, size_bytes, uploaded_by, uploaded_at, central_time
         ) VALUES (?, ?, ?, 'packet.pdf', 'application/pdf', 12, 'test', ?, '2026-12-09 08:00:00 CT')`,
      )
      .run(crypto.randomUUID(), parked.id, storedName, new Date().toISOString());

    const adminToken = await login(harness.base, "zz.admin", "correct-horse");
    const portal = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.parked", pin: "246813" },
    });
    assert.equal(portal.response.status, 200, portal.data.error);
    const foreman = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.parked", foreman: "ZZ Foreman", pin: "135791" },
    });
    assert.equal(foreman.response.status, 200, foreman.data.error);

    const inactiveListed = await request(harness.base, "/api/admin/companies?scope=all", { token: adminToken });
    assert.equal(inactiveListed.data.companies.some((company) => company.id === parked.id), true);
    assert.equal(inactiveListed.data.companies.find((company) => company.id === parked.id).active, false);

    const missingConfirm = await request(harness.base, `/api/admin/companies/${parked.id}/archive`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(missingConfirm.response.status, 400);
    assert.equal(missingConfirm.data.error, "Confirm archive.");

    const archived = await request(harness.base, `/api/admin/companies/${parked.id}/archive`, {
      method: "POST",
      token: adminToken,
      body: { confirm: true },
    });
    assert.equal(archived.response.status, 200, archived.data.error);
    assert.equal(archived.data.archived, true);
    assert.equal(harness.db.prepare("SELECT archived, active FROM companies WHERE id = ?").get(parked.id).archived, 1);
    assert.equal(harness.db.prepare("SELECT active FROM companies WHERE id = ?").get(parked.id).active, 0);

    const mainList = await request(harness.base, "/api/admin/companies?scope=all", { token: adminToken });
    assert.equal(mainList.data.companies.some((company) => company.id === parked.id), false);
    assert.equal(mainList.data.companies.some((company) => company.id === live.id), true);
    assert.equal(mainList.data.allCompanies.some((company) => company.id === parked.id && company.archived), true);

    const archivedList = await request(harness.base, "/api/admin/companies?scope=all&archived=1", { token: adminToken });
    assert.equal(archivedList.data.companies.some((company) => company.id === parked.id), true);
    assert.equal(archivedList.data.companies.some((company) => company.id === live.id), false);

    const placements = await request(harness.base, "/api/admin/placements", { token: adminToken });
    assert.equal(placements.data.companies.some((company) => company.id === parked.id), false);
    const roster = await request(harness.base, "/api/admin/roster", { token: adminToken });
    assert.equal(roster.data.companies.find((company) => company.id === parked.id).archived, true);

    const assignArchived = await request(harness.base, `/api/admin/employees/${worker.id}/place`, {
      method: "POST",
      token: adminToken,
      body: { companyId: parked.id, projectId: site.id },
    });
    assert.equal(assignArchived.response.status, 200, assignArchived.data.error);

    const other = await createEmployee(harness.db, { username: "zz.other", name: "ZZ Other", pin: "246811" });
    const placeOther = await request(harness.base, `/api/admin/employees/${other.id}/place`, {
      method: "POST",
      token: adminToken,
      body: { companyId: parked.id, projectId: site.id },
    });
    assert.equal(placeOther.response.status, 400);
    assert.equal(placeOther.data.error, "That company is archived.");

    const blockedLogin = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.parked", pin: "246813" },
    });
    assert.equal(blockedLogin.response.status, 403);
    assert.equal(blockedLogin.data.error, "This company is archived. Contact the office.");
    const blockedForeman = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.parked", foreman: "ZZ Foreman", pin: "135791" },
    });
    assert.equal(blockedForeman.response.status, 403);
    assert.equal(blockedForeman.data.error, "This company is archived. Contact the office.");
    const stalePortal = await request(harness.base, "/api/portal/timesheets", { token: portal.data.token });
    assert.equal(stalePortal.response.status, 401);
    const staleForeman = await request(harness.base, "/api/portal/timesheets", { token: foreman.data.token });
    assert.equal(staleForeman.response.status, 401);

    assert.equal(harness.db.prepare("SELECT id FROM timesheets WHERE id = ?").get(sheetId).id, sheetId);
    assert.equal(harness.db.prepare("SELECT company_id FROM employees WHERE id = ?").get(worker.id).company_id, parked.id);
    assert.equal(harness.db.prepare("SELECT company_id FROM projects WHERE id = ?").get(site.id).company_id, parked.id);
    assert.equal(
      harness.db.prepare("SELECT COUNT(*) AS n FROM company_attachments WHERE company_id = ?").get(parked.id).n,
      1,
    );
    assert.equal(fs.existsSync(path.join(harness.uploadDir, storedName)), true);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM company_foremen WHERE company_id = ?").get(parked.id).n, 1);

    const unarchived = await request(harness.base, `/api/admin/companies/${parked.id}/unarchive`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(unarchived.response.status, 200, unarchived.data.error);
    assert.equal(unarchived.data.archived, false);
    const restoredList = await request(harness.base, "/api/admin/companies?scope=all", { token: adminToken });
    assert.equal(restoredList.data.companies.some((company) => company.id === parked.id), true);
    const restoredLogin = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.parked", pin: "246813" },
    });
    assert.equal(restoredLogin.response.status, 200, restoredLogin.data.error);
    const restoredSession = await request(harness.base, "/api/portal/timesheets", { token: portal.data.token });
    assert.equal(restoredSession.response.status, 200, restoredSession.data.error);

    const archivedAgain = await request(harness.base, `/api/admin/companies/${parked.id}/archive`, {
      method: "POST",
      token: adminToken,
      body: { confirm: true },
    });
    assert.equal(archivedAgain.response.status, 200, archivedAgain.data.error);
    const deleted = await request(harness.base, `/api/admin/companies/${parked.id}/delete`, {
      method: "POST",
      token: adminToken,
      body: { confirm: true },
    });
    assert.equal(deleted.response.status, 200, deleted.data.error);
    assert.equal(harness.db.prepare("SELECT id FROM companies WHERE id = ?").get(parked.id), undefined);

    const audit = harness.db
      .prepare("SELECT action FROM admin_audit WHERE target_id = ? AND action LIKE 'company.%archive' ORDER BY id")
      .all(parked.id)
      .map((row) => row.action);
    assert.deepEqual(audit, ["company.archive", "company.unarchive", "company.archive"]);
  } finally {
    await harness.close();
  }
});

test("opening an older database adds the archived column without changing existing companies", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-archive-migrate-"));
  const dbPath = path.join(dir, "app.sqlite");
  try {
    const first = openDatabase(dbPath);
    const admin = await createEmployee(first, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const company = createCompany(first, { name: "ZZ Keep Co", ownerId: admin.id }, "test");
    first.exec("ALTER TABLE companies DROP COLUMN archived");
    first.close();

    const second = openDatabase(dbPath);
    const columns = second.prepare("PRAGMA table_info(companies)").all().map((column) => column.name);
    assert.equal(columns.includes("archived"), true);
    assert.equal(second.prepare("SELECT archived, name FROM companies WHERE id = ?").get(company.id).archived, 0);
    second.close();

    const third = openDatabase(dbPath);
    assert.equal(third.prepare("SELECT archived FROM companies WHERE id = ?").get(company.id).archived, 0);
    third.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
