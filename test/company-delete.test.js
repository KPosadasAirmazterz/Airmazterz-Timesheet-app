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

async function start(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-company-delete-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const uploadDir = path.join(dir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });
  const app = createApp(db, { ...options, uploadDir });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return {
    db,
    dir,
    uploadDir,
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

function insertPunch(db, { employeeId, projectId }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, '2026-12-09T14:00:00.000Z', '2026-12-09T20:30:00.000Z', 6.5, 'no_location', 'no_location')`,
  ).run(id, employeeId, projectId);
  return id;
}

function insertTimesheet(db, { employeeId, projectId, approvedCompanyId = null, approvedCompanyName = null }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO timesheets (
       id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
       date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at,
       approved_at, approved_company_id, approved_company_name
     ) VALUES (?, ?, ?, '2026-12-13', 'ZZ Foreman', '', 'ZZ Foreman', '2026-12-13',
       '2026-12-13', 6.5, 0, 6.5, '[]', '2026-12-09T20:30:00.000Z', ?, ?, ?)`,
  ).run(
    id,
    employeeId,
    projectId,
    approvedCompanyId ? "2026-12-13T18:00:00.000Z" : null,
    approvedCompanyId,
    approvedCompanyName,
  );
  return id;
}

test("company hard-delete requires an admin, confirmation, and cleans linked records", async () => {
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
    const crew = await createEmployee(harness.db, {
      username: "zz.crew",
      name: "ZZ Crew",
      pin: "135790",
    });
    const empty = createCompany(harness.db, { name: "ZZ Empty Co", ownerId: admin.id }, "test");
    const history = createCompany(harness.db, { name: "ZZ History Co", ownerId: admin.id }, "test");
    const keep = createCompany(harness.db, { name: "ZZ Keep Co", ownerId: admin.id }, "test");
    const emptySite = createProject(harness.db, {
      name: "ZZ Empty Yard",
      ownerId: admin.id,
      companyId: empty.id,
    });
    const historySite = createProject(harness.db, {
      name: "ZZ History Yard",
      ownerId: admin.id,
      companyId: history.id,
    });
    const keepSite = createProject(harness.db, {
      name: "ZZ Keep Yard",
      ownerId: admin.id,
      companyId: keep.id,
    });
    await setCompanyPortal(harness.db, empty.id, { username: "zz.empty", pin: "246813", active: true }, "test");
    await setCompanyPortal(harness.db, history.id, { username: "zz.history", pin: "246814", active: true }, "test");
    await addCompanyForeman(harness.db, empty.id, { name: "ZZ Foreman", pin: "135791" }, "test");
    setWorkerAssignment(
      harness.db,
      worker.id,
      { projectId: emptySite.id, foreman: "ZZ Foreman", inHouseForeman: false },
      "test",
    );
    harness.db.prepare("UPDATE employees SET company_id = ? WHERE id = ?").run(empty.id, worker.id);
    setWorkerAssignment(
      harness.db,
      crew.id,
      { projectId: historySite.id, foreman: "ZZ Foreman", inHouseForeman: false },
      "test",
    );
    harness.db.prepare("UPDATE employees SET company_id = ? WHERE id = ?").run(history.id, crew.id);
    harness.db
      .prepare("INSERT INTO company_bill_rates (company_id, position, trade, hourly_rate) VALUES (?, 0, 'Welding', 45)")
      .run(empty.id);
    const storedName = `${crypto.randomUUID()}.pdf`;
    fs.writeFileSync(path.join(harness.uploadDir, storedName), "%PDF-1.4 test");
    harness.db
      .prepare(
        `INSERT INTO company_attachments (
           id, company_id, stored_name, original_name, content_type, size_bytes, uploaded_by, uploaded_at, central_time
         ) VALUES (?, ?, ?, 'packet.pdf', 'application/pdf', 12, 'test', ?, '2026-12-09 08:00:00 CT')`,
      )
      .run(crypto.randomUUID(), empty.id, storedName, new Date().toISOString());
    harness.db
      .prepare(
        `INSERT INTO company_proposal_files (
           id, company_id, filename, content_type, size_bytes, body, uploaded_by, created_at, central_time
         ) VALUES (?, ?, 'proposal.pdf', 'application/pdf', 4, ?, 'test', ?, '2026-12-09 08:00:00 CT')`,
      )
      .run(crypto.randomUUID(), empty.id, Buffer.from("%PDF"), new Date().toISOString());

    const punchId = insertPunch(harness.db, { employeeId: crew.id, projectId: historySite.id });
    const sheetId = insertTimesheet(harness.db, {
      employeeId: crew.id,
      projectId: historySite.id,
      approvedCompanyId: history.id,
      approvedCompanyName: "ZZ History Co",
    });
    harness.db
      .prepare(
        `INSERT INTO timesheet_flags (
           id, employee_id, project_id, week_ending, company_id, company_name, note, flagged_at
         ) VALUES (?, ?, ?, '2026-12-13', ?, 'ZZ History Co', 'Check hours', '2026-12-13T18:00:00.000Z')`,
      )
      .run(crypto.randomUUID(), crew.id, historySite.id, history.id);

    const adminToken = await login(harness.base, "zz.admin", "correct-horse");
    const crewToken = await login(harness.base, "zz.worker", "246810");
    const portal = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.empty", pin: "246813" },
    });
    assert.equal(portal.response.status, 200, portal.data.error);

    const anon = await request(harness.base, `/api/admin/companies/${empty.id}/delete`, {
      method: "POST",
      body: { confirm: true },
    });
    assert.equal(anon.response.status, 401);

    const crewDenied = await request(harness.base, `/api/admin/companies/${empty.id}/delete`, {
      method: "POST",
      token: crewToken,
      body: { confirm: true },
    });
    assert.equal(crewDenied.response.status, 403);

    const portalDenied = await request(harness.base, `/api/admin/companies/${empty.id}/delete`, {
      method: "POST",
      token: portal.data.token,
      body: { confirm: true },
    });
    assert.equal(portalDenied.response.status, 403);

    const missing = await request(harness.base, `/api/admin/companies/${empty.id}/delete`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(missing.response.status, 400);
    assert.equal(missing.data.error, "Confirm permanent deletion.");
    assert.equal(harness.db.prepare("SELECT id FROM companies WHERE id = ?").get(empty.id).id, empty.id);

    const unknown = await request(harness.base, "/api/admin/companies/missing-company/delete", {
      method: "POST",
      token: adminToken,
      body: { confirm: true },
    });
    assert.equal(unknown.response.status, 404);

    const deletedEmpty = await request(harness.base, `/api/admin/companies/${empty.id}/delete`, {
      method: "POST",
      token: adminToken,
      body: { confirm: true },
    });
    assert.equal(deletedEmpty.response.status, 200, deletedEmpty.data.error);
    assert.equal(deletedEmpty.data.deleted, true);
    assert.deepEqual(deletedEmpty.data.removedSites, ["ZZ Empty Yard"]);
    assert.equal(harness.db.prepare("SELECT id FROM companies WHERE id = ?").get(empty.id), undefined);
    assert.equal(harness.db.prepare("SELECT id FROM projects WHERE id = ?").get(emptySite.id), undefined);
    assert.equal(harness.db.prepare("SELECT company_id FROM employees WHERE id = ?").get(worker.id).company_id, null);
    assert.equal(
      harness.db.prepare("SELECT assigned_project_id FROM employees WHERE id = ?").get(worker.id).assigned_project_id,
      null,
    );
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM company_sessions WHERE company_id = ?").get(empty.id).n, 0);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM company_foremen WHERE company_id = ?").get(empty.id).n, 0);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM company_bill_rates WHERE company_id = ?").get(empty.id).n, 0);
    assert.equal(
      harness.db.prepare("SELECT COUNT(*) AS n FROM company_proposal_files WHERE company_id = ?").get(empty.id).n,
      0,
    );
    assert.equal(
      harness.db.prepare("SELECT COUNT(*) AS n FROM company_attachments WHERE company_id = ?").get(empty.id).n,
      0,
    );
    assert.equal(fs.existsSync(path.join(harness.uploadDir, storedName)), false);

    const portalGone = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.empty", pin: "246813" },
    });
    assert.equal(portalGone.response.status, 401);
    const oldSession = await request(harness.base, "/api/portal/timesheets", { token: portal.data.token });
    assert.equal(oldSession.response.status, 401);

    const deletedHistory = await request(harness.base, `/api/admin/companies/${history.id}/delete`, {
      method: "POST",
      token: adminToken,
      body: { confirm: true },
    });
    assert.equal(deletedHistory.response.status, 200, deletedHistory.data.error);
    assert.deepEqual(deletedHistory.data.keptSites, ["ZZ History Yard"]);
    assert.equal(harness.db.prepare("SELECT id FROM companies WHERE id = ?").get(history.id), undefined);
    const keptProject = harness.db.prepare("SELECT company_id FROM projects WHERE id = ?").get(historySite.id);
    assert.equal(keptProject.company_id, null);
    assert.equal(harness.db.prepare("SELECT id FROM punches WHERE id = ?").get(punchId).id, punchId);
    const sheet = harness.db
      .prepare("SELECT approved_company_id, approved_company_name FROM timesheets WHERE id = ?")
      .get(sheetId);
    assert.equal(sheet.approved_company_id, null);
    assert.equal(sheet.approved_company_name, "ZZ History Co");
    assert.throws(
      () => harness.db.prepare("UPDATE timesheets SET notes = 'nope' WHERE id = ?").run(sheetId),
      /approved timesheet is locked/,
    );
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM timesheet_flags WHERE company_id = ?").get(history.id).n, 0);
    assert.equal(harness.db.prepare("SELECT company_id FROM employees WHERE id = ?").get(crew.id).company_id, null);
    assert.equal(
      harness.db.prepare("SELECT assigned_project_id FROM employees WHERE id = ?").get(crew.id).assigned_project_id,
      historySite.id,
    );

    const historyPortal = await request(harness.base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.history", pin: "246814" },
    });
    assert.equal(historyPortal.response.status, 401);

    const listed = await request(harness.base, "/api/admin/companies?scope=all", { token: adminToken });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.companies.some((company) => company.id === empty.id || company.id === history.id), false);
    assert.equal(listed.data.companies.some((company) => company.id === keep.id), true);
    assert.equal(listed.data.unassigned.some((site) => site.id === historySite.id), true);
    assert.equal(harness.db.prepare("SELECT id FROM projects WHERE id = ?").get(keepSite.id).id, keepSite.id);

    for (const urlPath of [
      "/api/admin/out?scope=all",
      "/api/admin/roster",
      "/api/admin/assignments",
      "/api/admin/activity",
    ]) {
      const page = await request(harness.base, urlPath, { token: adminToken });
      assert.equal(page.response.status, 200, urlPath);
    }
    const invoiceDenied = await request(harness.base, "/api/admin/invoice?weekEnding=2026-12-13", { token: adminToken });
    assert.equal(invoiceDenied.response.status, 403);
    assert.equal(invoiceDenied.data.error, "Super admin access required.");

    await createEmployee(harness.db, {
      username: "p.mireles",
      name: "Patrick Mireles",
      pin: "correct-horse",
      role: "admin",
    });
    const superToken = await login(harness.base, "p.mireles", "correct-horse");
    const invoice = await request(harness.base, "/api/admin/invoice?weekEnding=2026-12-13", { token: superToken });
    assert.equal(invoice.response.status, 200);

    const audit = harness.db
      .prepare("SELECT action, target_id, before_json, after_json FROM admin_audit WHERE action = 'company.delete' ORDER BY id")
      .all();
    assert.equal(audit.length, 2);
    assert.equal(audit[0].target_id, empty.id);
    assert.match(audit[0].before_json, /ZZ Empty Co/);
    assert.match(audit[0].after_json, /deleted/);
    assert.equal(audit[1].target_id, history.id);
  } finally {
    await harness.close();
  }
});
