import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { priceLine, priceLineAgain, PAYMENT_TERMS, sumMoney, sumMoneyAgain } from "../server/invoices.js";
import { createClientAccount } from "../server/portal.js";

const WEEK = "2026-12-13";
const TERMS =
  "Payment terms: Due upon receipt. No net terms. Airmazterz pays its workers every Friday, so please pay this invoice as soon as you receive it.";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-invoice-"));
}

async function start() {
  const dir = tempDir();
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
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

function insertClosedPunch(db, { employeeId, projectId, clockIn, hours }) {
  const clockOut = new Date(Date.parse(clockIn) + hours * 3600 * 1000).toISOString();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours,
       in_status, in_lat, in_lng, in_accuracy, in_captured_at,
       out_status, out_lat, out_lng, out_accuracy, out_captured_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'captured', 32.701, -96.801, 15, ?, 'captured', 32.702, -96.802, 20, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours, clockIn, clockOut);
}

function insertTimesheet(db, { employeeId, projectId, signature = "ZZ Foreman", signatureDate = WEEK }) {
  db.prepare(
    `INSERT INTO timesheets (
       id, employee_id, project_id, week_ending, foreman, notes, signature,
       signature_date, date_submitted, regular_hours, overtime_hours, total_hours,
       days_json, submitted_at
     ) VALUES (?, ?, ?, ?, 'ZZ Foreman', '', ?, ?, ?, 0, 0, 0, '{}', ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    projectId,
    WEEK,
    signature,
    signatureDate,
    WEEK,
    new Date().toISOString(),
  );
}

async function adminToken(base) {
  const login = await request(base, "/api/login", {
    method: "POST",
    body: { username: "zz.admin", pin: "correct-horse" },
  });
  assert.equal(login.response.status, 200);
  return login.data.token;
}

test("invoice math bills regular hours at the bill rate and overtime at 1.5x", () => {
  assert.equal(PAYMENT_TERMS, TERMS);
  const straight = priceLine(40, 5, 50);
  assert.equal(straight.rate, 50);
  assert.equal(straight.overtimeRate, 75);
  assert.equal(straight.regularAmount, 2000);
  assert.equal(straight.overtimeAmount, 375);
  assert.equal(straight.lineTotal, 2375);
  assert.equal(priceLineAgain(40, 5, 50).lineTotal, 2375);

  const odd = priceLine(10, 2, 33.33);
  assert.equal(odd.lineTotal, priceLineAgain(10, 2, 33.33).lineTotal);
  assert.equal(sumMoney([odd.lineTotal, 2375]), sumMoneyAgain([odd.lineTotal, 2375]));

  for (const rate of [10, 22.5, 33.33, 50, 75.25, 100]) {
    for (const regular of [0, 0.25, 8, 40]) {
      for (const overtime of [0, 0.5, 2, 7.5]) {
        assert.equal(
          priceLine(regular, overtime, rate).lineTotal,
          priceLineAgain(regular, overtime, rate).lineTotal,
          `${regular}h + ${overtime} OT at ${rate}`,
        );
      }
    }
  }

  for (const file of ["public/dashboard.js", "public/portal.js", "public/invoice.js", "server/invoices.js"]) {
    const source = fs.readFileSync(file, "utf8");
    assert.match(source, /payment-terms\.js/);
    assert.equal(source.includes("Due upon receipt"), false, file);
  }
  const dashboard = fs.readFileSync("public/dashboard.js", "utf8");
  assert.match(dashboard, /invoice\.status === "ready"[\s\S]{0,240}Send Invoice/);
  assert.match(dashboard, /Set a bill rate/);
});

test("a draft uses the company bill rate unless the project overrides it, and never the pay rate", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "zz.worker", name: "ZZ Worker", pin: "246810" });
    const company = createCompany(db, { name: "ZZ Test Client A", ownerId: admin.id }, "cli");
    const override = createProject(db, { name: "ZZ Override Dock", ownerId: admin.id, companyId: company.id });
    const standard = createProject(db, { name: "ZZ Standard Yard", ownerId: admin.id, companyId: company.id });
    db.prepare(
      `INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at)
       VALUES (?, ?, 13.37, '2026-12-07', ?)`,
    ).run(crypto.randomUUID(), worker.id, new Date().toISOString());
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: override.id,
      clockIn: "2026-12-07T14:00:00.000Z",
      hours: 30,
    });
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: standard.id,
      clockIn: "2026-12-09T15:00:00.000Z",
      hours: 20,
    });
    insertTimesheet(db, { employeeId: worker.id, projectId: override.id });
    insertTimesheet(db, { employeeId: worker.id, projectId: standard.id });

    const token = await adminToken(base);
    const flat = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { billRate: "50", flatRate: 100 },
    });
    assert.equal(flat.response.status, 400);
    const companyRate = await request(base, `/api/admin/companies/${company.id}`, {
      method: "POST",
      token,
      body: { billRate: "50" },
    });
    assert.equal(companyRate.response.status, 200);
    assert.equal(companyRate.data.billRate, 50);
    const projectRate = await request(base, `/api/admin/projects/${override.id}/bill-rate`, {
      method: "POST",
      token,
      body: { billRate: "80" },
    });
    assert.equal(projectRate.response.status, 200);
    assert.equal(projectRate.data.billRate, 80);

    const generated = await request(base, "/api/admin/invoices/generate", {
      method: "POST",
      token,
      body: { weekEnding: WEEK },
    });
    assert.equal(generated.response.status, 201);
    assert.equal(generated.data.created.length, 1);
    assert.equal(generated.data.created[0].total, 3650);

    const invoice = await request(base, `/api/admin/invoices/${generated.data.created[0].id}`, { token });
    assert.equal(invoice.response.status, 200);
    assert.equal(invoice.data.paymentTerms, PAYMENT_TERMS);
    assert.equal(invoice.data.total, 3650);
    assert.equal(invoice.data.statusLabel, "Draft");
    const overrideLine = invoice.data.lines.find((line) => line.project === "ZZ Override Dock");
    const standardLine = invoice.data.lines.find((line) => line.project === "ZZ Standard Yard");
    assert.equal(overrideLine.worker, "ZZ Worker");
    assert.deepEqual(
      { regular: overrideLine.regularHours, overtime: overrideLine.overtimeHours, rate: overrideLine.rate, total: overrideLine.lineTotal },
      { regular: 30, overtime: 0, rate: 80, total: 2400 },
    );
    assert.deepEqual(
      { regular: standardLine.regularHours, overtime: standardLine.overtimeHours, rate: standardLine.rate, total: standardLine.lineTotal },
      { regular: 10, overtime: 10, rate: 50, total: 1250 },
    );
    assert.equal(invoice.text.includes("13.37"), false);
    assert.equal(invoice.text.includes("payRate"), false);
    assert.equal(invoice.text.includes("pay_rate"), false);

    const tooSoon = await request(base, `/api/admin/invoices/${invoice.data.id}/send`, { method: "POST", token, body: {} });
    assert.equal(tooSoon.response.status, 400);

    const ready = await request(base, `/api/admin/invoices/${invoice.data.id}/ready`, { method: "POST", token, body: {} });
    assert.equal(ready.response.status, 200, JSON.stringify(ready.data));
    assert.equal(ready.data.status, "ready");
    assert.equal(ready.data.statusLabel, "Ready");

    db.prepare("UPDATE punches SET hours = hours + 1 WHERE project_id = ?").run(standard.id);
    const again = await request(base, "/api/admin/invoices/generate", {
      method: "POST",
      token,
      body: { weekEnding: WEEK },
    });
    assert.equal(again.data.skipped.length, 1);
    assert.equal(again.data.updated.length, 0);
    const frozen = db.prepare("SELECT regular_hours, overtime_hours, bill_rate, line_total FROM invoice_lines WHERE project_id = ?").get(standard.id);
    assert.equal(frozen.regular_hours, 10);
    assert.equal(frozen.overtime_hours, 10);
    assert.equal(frozen.bill_rate, 50);
    assert.equal(frozen.line_total, 1250);

    const sent = await request(base, `/api/admin/invoices/${invoice.data.id}/send`, { method: "POST", token, body: {} });
    assert.equal(sent.response.status, 200);
    assert.equal(sent.data.status, "sent");
    const audit = db.prepare("SELECT action FROM admin_audit WHERE action LIKE 'invoice.%' ORDER BY id").all();
    assert.deepEqual(
      audit.map((row) => row.action),
      ["invoice.generate", "invoice.ready", "invoice.send"],
    );
  } finally {
    await harness.close();
  }
});

test("ready is blocked by a hours mismatch, an unsigned timesheet, or a missing bill rate", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const token = await adminToken(base);
    const companies = {};
    for (const name of ["ZZ Mismatch", "ZZ Unsigned", "ZZ Blank", "ZZ No Rate"]) {
      const company = createCompany(db, { name, ownerId: admin.id }, "cli");
      const project = createProject(db, { name: `${name} Site`, ownerId: admin.id, companyId: company.id });
      const worker = await createEmployee(db, {
        username: name.toLowerCase().replace(/\s+/g, "."),
        name: `${name} Worker`,
        pin: "246810",
      });
      insertClosedPunch(db, {
        employeeId: worker.id,
        projectId: project.id,
        clockIn: "2026-12-08T14:00:00.000Z",
        hours: 8,
      });
      companies[name] = { company, project, worker };
    }
    for (const name of ["ZZ Mismatch", "ZZ Unsigned", "ZZ Blank"]) {
      const saved = await request(base, `/api/admin/companies/${companies[name].company.id}`, {
        method: "POST",
        token,
        body: { billRate: 50 },
      });
      assert.equal(saved.response.status, 200);
    }
    insertTimesheet(db, {
      employeeId: companies["ZZ Mismatch"].worker.id,
      projectId: companies["ZZ Mismatch"].project.id,
    });
    insertTimesheet(db, {
      employeeId: companies["ZZ Blank"].worker.id,
      projectId: companies["ZZ Blank"].project.id,
      signature: "   ",
      signatureDate: "",
    });
    insertTimesheet(db, {
      employeeId: companies["ZZ No Rate"].worker.id,
      projectId: companies["ZZ No Rate"].project.id,
    });

    const generated = await request(base, "/api/admin/invoices/generate", {
      method: "POST",
      token,
      body: { weekEnding: WEEK },
    });
    assert.equal(generated.response.status, 201);
    assert.equal(generated.data.created.length, 4);
    const byCompany = new Map(generated.data.created.map((row) => [row.companyName, row]));

    const mismatchId = byCompany.get("ZZ Mismatch").id;
    db.prepare("UPDATE invoices SET total = 1 WHERE id = ?").run(mismatchId);
    const badTotal = await request(base, `/api/admin/invoices/${mismatchId}/ready`, { method: "POST", token, body: {} });
    assert.equal(badTotal.response.status, 409);
    assert.equal(badTotal.data.issues.some((issue) => issue.includes("Invoice total does not match the lines.")), true);
    assert.equal(db.prepare("SELECT status FROM invoices WHERE id = ?").get(mismatchId).status, "draft");

    const fixed = await request(base, "/api/admin/invoices/generate", {
      method: "POST",
      token,
      body: { weekEnding: WEEK },
    });
    assert.equal(fixed.data.updated.some((row) => row.id === mismatchId), true);
    db.prepare("UPDATE punches SET hours = 9 WHERE employee_id = ?").run(companies["ZZ Mismatch"].worker.id);
    const badHours = await request(base, `/api/admin/invoices/${mismatchId}/ready`, { method: "POST", token, body: {} });
    assert.equal(badHours.response.status, 409);
    assert.equal(badHours.data.issues.some((issue) => /punches have 9 regular/.test(issue)), true);

    const unsigned = await request(base, `/api/admin/invoices/${byCompany.get("ZZ Unsigned").id}/ready`, {
      method: "POST",
      token,
      body: {},
    });
    assert.equal(unsigned.response.status, 409);
    assert.equal(unsigned.data.issues.some((issue) => issue.includes("no signed timesheet")), true);

    const blank = await request(base, `/api/admin/invoices/${byCompany.get("ZZ Blank").id}/ready`, {
      method: "POST",
      token,
      body: {},
    });
    assert.equal(blank.response.status, 409);
    assert.equal(blank.data.issues.some((issue) => issue.includes("no signed timesheet")), true);

    const missing = await request(base, `/api/admin/invoices/${byCompany.get("ZZ No Rate").id}/ready`, {
      method: "POST",
      token,
      body: {},
    });
    assert.equal(missing.response.status, 409);
    assert.equal(missing.data.issues.some((issue) => issue.includes("Set a bill rate for ZZ No Rate Site.")), true);
    const page = await request(base, "/api/admin/companies?scope=all", { token });
    const noRate = page.data.companies.find((company) => company.name === "ZZ No Rate");
    assert.equal(noRate.needsBillRate, true);
    assert.equal(noRate.sites[0].needsBillRate, true);
    assert.equal(noRate.invoices[0].needsBillRate, true);
    assert.equal(noRate.billRate, null);
  } finally {
    await harness.close();
  }
});

test("a client cannot see or pay another company's invoice, and confirming a notice marks it paid", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const workerA = await createEmployee(db, { username: "zz.worker.a", name: "ZZ Worker A", pin: "246810" });
    const workerB = await createEmployee(db, { username: "zz.worker.b", name: "ZZ Worker B", pin: "135790" });
    const companyA = createCompany(db, { name: "ZZ Test Client A", ownerId: admin.id }, "cli");
    const companyB = createCompany(db, { name: "ZZ Test Client B", ownerId: admin.id }, "cli");
    const siteA = createProject(db, { name: "ZZ Dock A", ownerId: admin.id, companyId: companyA.id });
    const siteB = createProject(db, { name: "ZZ Dock B", ownerId: admin.id, companyId: companyB.id });
    insertClosedPunch(db, {
      employeeId: workerA.id,
      projectId: siteA.id,
      clockIn: "2026-12-07T14:00:00.000Z",
      hours: 8,
    });
    insertClosedPunch(db, {
      employeeId: workerB.id,
      projectId: siteB.id,
      clockIn: "2026-12-07T14:00:00.000Z",
      hours: 8,
    });
    insertTimesheet(db, { employeeId: workerA.id, projectId: siteA.id });
    insertTimesheet(db, { employeeId: workerB.id, projectId: siteB.id });
    db.prepare("UPDATE companies SET bill_rate = 50 WHERE id = ?").run(companyA.id);
    db.prepare("UPDATE companies SET bill_rate = 60 WHERE id = ?").run(companyB.id);
    await createClientAccount(db, {
      company: "ZZ Test Client A",
      username: "client.a",
      password: "portal-pass-a",
      name: "ZZ Client A",
    });
    await createClientAccount(db, {
      company: "ZZ Test Client B",
      username: "client.b",
      password: "portal-pass-b",
      name: "ZZ Client B",
    });

    const token = await adminToken(base);
    const generated = await request(base, "/api/admin/invoices/generate", {
      method: "POST",
      token,
      body: { weekEnding: WEEK },
    });
    assert.equal(generated.data.created.length, 2);
    const invoiceA = generated.data.created.find((row) => row.companyName === "ZZ Test Client A");
    const invoiceB = generated.data.created.find((row) => row.companyName === "ZZ Test Client B");
    assert.equal(invoiceA.total, 400);
    assert.equal(invoiceB.total, 480);
    for (const invoice of [invoiceA, invoiceB]) {
      const ready = await request(base, `/api/admin/invoices/${invoice.id}/ready`, { method: "POST", token, body: {} });
      assert.equal(ready.response.status, 200, invoice.companyName);
    }

    const loginA = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "client.a", password: "portal-pass-a" },
    });
    assert.equal(loginA.response.status, 200);
    const tokenA = loginA.data.token;
    const hidden = await request(base, `/api/portal/invoices?companyId=${companyB.id}`, { token: tokenA });
    assert.equal(hidden.response.status, 200);
    assert.equal(hidden.data.invoices.length, 0);
    const earlyPay = await request(base, `/api/portal/invoices/${invoiceA.id}/pay`, {
      method: "POST",
      token: tokenA,
      body: { method: "ach", amount: "400", reference: "TEST-0001", date: "2026-12-11" },
    });
    assert.equal(earlyPay.response.status, 404);

    for (const invoice of [invoiceA, invoiceB]) {
      const sent = await request(base, `/api/admin/invoices/${invoice.id}/send`, { method: "POST", token, body: {} });
      assert.equal(sent.response.status, 200);
    }

    const listA = await request(base, `/api/portal/invoices?companyId=${companyB.id}`, { token: tokenA });
    assert.equal(listA.data.invoices.length, 1);
    assert.equal(listA.data.invoices[0].id, invoiceA.id);
    assert.equal(listA.data.invoices[0].company.name, "ZZ Test Client A");
    assert.equal(listA.data.invoices[0].paymentTerms, PAYMENT_TERMS);
    assert.equal(listA.data.invoices[0].lines[0].rate, 50);
    assert.equal(listA.data.invoices[0].total, 400);
    assert.equal(listA.text.includes("ZZ Test Client B"), false);
    assert.equal(listA.text.includes("ZZ Dock B"), false);
    assert.equal(listA.text.includes("ZZ Worker B"), false);
    assert.equal(listA.text.includes(invoiceB.id), false);
    assert.equal(listA.text.includes("13.37"), false);

    const seenB = await request(base, `/api/portal/invoices/${invoiceB.id}`, { token: tokenA });
    assert.equal(seenB.response.status, 404);
    assert.equal(seenB.text.includes("ZZ Dock B"), false);
    const payB = await request(base, `/api/portal/invoices/${invoiceB.id}/pay`, {
      method: "POST",
      token: tokenA,
      body: { method: "check", amount: "480", reference: "TEST-0001", date: "2026-12-11", companyId: companyB.id },
    });
    assert.equal(payB.response.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM invoice_payments WHERE invoice_id = ?").get(invoiceB.id).n, 0);

    const crew = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker.a", pin: "246810" },
    });
    const crewPay = await request(base, `/api/portal/invoices/${invoiceA.id}/pay`, {
      method: "POST",
      token: crew.data.token,
      body: { method: "ach", amount: "400", reference: "TEST-0001", date: "2026-12-11" },
    });
    assert.equal(crewPay.response.status, 401);
    const clientAdmin = await request(base, "/api/admin/invoices/generate", {
      method: "POST",
      token: tokenA,
      body: { weekEnding: WEEK },
    });
    assert.equal(clientAdmin.response.status, 401);

    const paid = await request(base, `/api/portal/invoices/${invoiceA.id}/pay`, {
      method: "POST",
      token: tokenA,
      body: { method: "ACH", amount: "400.00", reference: "TEST-0001", date: "2026-12-11" },
    });
    assert.equal(paid.response.status, 201);
    assert.equal(paid.data.status, "payment_submitted");
    assert.equal(paid.data.statusLabel, "Payment submitted");
    assert.equal(paid.data.payment.reference, "TEST-0001");
    assert.equal(paid.data.payment.method, "ach");
    assert.equal(paid.data.payment.amount, 400);
    assert.equal(paid.data.payment.date, "2026-12-11");

    const adminView = await request(base, "/api/admin/companies?scope=all", { token });
    const row = adminView.data.companies.find((company) => company.name === "ZZ Test Client A").invoices[0];
    assert.equal(row.status, "payment_submitted");
    assert.equal(row.statusLabel, "Payment submitted");
    assert.equal(row.payment.reference, "TEST-0001");
    assert.equal(row.paymentTerms, PAYMENT_TERMS);

    const confirmed = await request(base, `/api/admin/invoices/${invoiceA.id}/confirm`, { method: "POST", token, body: {} });
    assert.equal(confirmed.response.status, 200);
    assert.equal(confirmed.data.status, "paid");
    assert.equal(confirmed.data.statusLabel, "Paid");
    const stillB = db.prepare("SELECT status FROM invoices WHERE id = ?").get(invoiceB.id);
    assert.equal(stillB.status, "sent");
    const actions = db.prepare("SELECT action FROM admin_audit WHERE action LIKE 'invoice.%' ORDER BY id").all().map((row) => row.action);
    assert.equal(actions.includes("invoice.send"), true);
    assert.equal(actions.includes("invoice.confirm"), true);
    assert.equal(actions.includes("invoice.pay"), false);
  } finally {
    await harness.close();
  }
});
