process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SIGNATURE_PNG = `data:image/png;base64,${TINY_PNG.toString("base64")}`;
const SSN = "123-45-6789";

function application(overrides = {}) {
  return {
    position: "Welding",
    yearsExperience: 8,
    ownTools: "partial",
    driversLicense: "yes",
    certifications: "",
    willingToTravel: "no",
    preferredLanguage: "english",
    fullName: "Mock Applicant",
    phone: "214-555-0199",
    email: "mock.applicant@example.com",
    city: "Dallas",
    state: "TX",
    address1: "123 Fake Street",
    address2: "",
    zip: "75201",
    availabilityStart: "2026-12-15",
    workHistory: [],
    references: [
      { name: "Pat Example", phone: "214-555-0101", relationship: "Foreman", company: "Fake Metal Co" },
      { name: "Sam Example", phone: "214-555-0102", relationship: "Coworker", company: "Fake Metal Co" },
    ],
    emergency: { name: "Pat Example", relationship: "Sibling", phone: "214-555-0198" },
    consent: true,
    ...overrides,
  };
}

function packet(overrides = {}) {
  return {
    firstName: "Mock",
    middleInitial: "",
    lastName: "Applicant",
    otherLastNames: "",
    address1: "123 Fake Street",
    address2: "",
    city: "Dallas",
    state: "TX",
    zip: "75201",
    ssn: SSN,
    w4: {
      exempt: false,
      filingStatus: "single",
      step2: "none",
      claimDependents: false,
      qualifyingChildren: 0,
      otherDependents: 0,
      otherCredits: "0",
      otherIncome: "0",
      deductions: "0",
      extraWithholding: "0",
    },
    i9: {
      dateOfBirth: "1990-04-02",
      citizenship: "citizen",
      workAuthorizationUntil: "",
      document: "none",
      aNumber: "",
      i94Number: "",
      passportNumber: "",
      passportCountry: "",
      preparerUsed: false,
    },
    directDeposit: {
      payMethod: "direct_deposit",
      bankName: "Fake Bank",
      routingNumber: "111000025",
      accountNumber: "9876543210",
      accountType: "checking",
      acknowledged: true,
    },
    emergency: { name: "Pat Example", relationship: "Sibling", phone: "214-555-0198" },
    acknowledgements: { atWill: true, truthful: true },
    signaturePng: SIGNATURE_PNG,
    ...overrides,
  };
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-approve-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, { trustProxy: true });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  return {
    db,
    base: `http://127.0.0.1:${server.address().port}`,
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
  return { response, data, text };
}

async function completePacket(base, { adminToken, person = application(), form = packet(), ip = "203.0.113.80" }) {
  const submitted = await request(base, "/api/apply", { method: "POST", ip, body: person });
  assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
  const sent = await request(base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
    method: "POST",
    token: adminToken,
    body: {},
  });
  assert.equal(sent.response.status, 201, sent.data?.error || sent.text);
  const token = new URL(sent.data.url).pathname.split("/").pop();
  const saved = await request(base, `/api/hire/${token}`, { method: "POST", body: form });
  assert.equal(saved.response.status, 201, saved.data?.error || saved.text);
  return submitted.data.id;
}

test("approving a completed packet adds one roster worker, assigns company and site, and cannot run twice", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ Office",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const company = createCompany(
      db,
      { name: "ZZ Hire Co", ownerId: admin.id, address: "100 Fake St", city: "Dallas" },
      "test",
    );
    const other = createCompany(
      db,
      { name: "ZZ Other Co", ownerId: admin.id, address: "9 Other Rd", city: "Austin" },
      "test",
    );
    const yard = createProject(db, { name: "ZZ Hire Yard", ownerId: admin.id, companyId: company.id });
    createProject(db, { name: "PO 4401", ownerId: admin.id, companyId: company.id });
    const otherYard = createProject(db, { name: "ZZ Other Yard", ownerId: admin.id, companyId: other.id });

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const applicationId = await completePacket(base, { adminToken });
    const beforeCipher = db
      .prepare("SELECT ssn_ciphertext FROM new_hire_packets WHERE application_id = ?")
      .get(applicationId).ssn_ciphertext;
    const beforeWorkers = db.prepare("SELECT COUNT(*) AS n FROM employees WHERE role = 'employee'").get().n;

    const placements = await request(base, "/api/admin/placements", { token: adminToken });
    assert.equal(placements.response.status, 200);
    const hireCo = placements.data.companies.find((item) => item.name === "ZZ Hire Co");
    assert.ok(hireCo);
    assert.equal(
      hireCo.sites.find((site) => site.id === yard.id).label,
      "ZZ Hire Co, 100 Fake St, Dallas — ZZ Hire Yard",
    );
    assert.equal(
      hireCo.sites.find((site) => site.label === "ZZ Hire Co, 100 Fake St, Dallas").label.includes("PO"),
      false,
    );

    const anon = await request(base, `/api/admin/applicants/${applicationId}/approve`, {
      method: "POST",
      body: { companyId: company.id, projectId: yard.id },
    });
    assert.equal(anon.response.status, 401);
    const crew = await request(base, `/api/admin/applicants/${applicationId}/approve`, {
      method: "POST",
      token: crewLogin.data.token,
      body: { companyId: company.id, projectId: yard.id },
    });
    assert.equal(crew.response.status, 403);
    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "zz.hireco", pin: "135791", active: true },
    });
    const portalLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.hireco", pin: "135791" },
    });
    assert.equal(portalLogin.response.status, 200, portalLogin.data?.error || portalLogin.text);
    const portal = await request(base, `/api/admin/applicants/${applicationId}/approve`, {
      method: "POST",
      token: portalLogin.data.token,
      body: { companyId: company.id, projectId: yard.id },
    });
    assert.equal(portal.response.status, 403);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE role = 'employee'").get().n, beforeWorkers);

    const wrongSite = await request(base, `/api/admin/applicants/${applicationId}/approve`, {
      method: "POST",
      token: adminToken,
      body: { companyId: company.id, projectId: otherYard.id },
    });
    assert.equal(wrongSite.response.status, 400);
    assert.match(wrongSite.data.error, /job site/i);
    const noPacket = await request(base, `/api/admin/applicants/${cryptoId()}/approve`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(noPacket.response.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE role = 'employee'").get().n, beforeWorkers);

    const approved = await request(base, `/api/admin/applicants/${applicationId}/approve`, {
      method: "POST",
      token: adminToken,
      body: { companyId: company.id, projectId: yard.id },
    });
    assert.equal(approved.response.status, 201, approved.data?.error || approved.text);
    const worker = approved.data.worker;
    assert.equal(approved.data.hired, true);
    assert.equal(worker.name, "Mock Applicant");
    assert.equal(worker.username, "mock.applicant");
    assert.match(worker.pin, /^\d{6}$/);
    assert.equal(worker.companyId, company.id);
    assert.equal(worker.companyName, "ZZ Hire Co");
    assert.equal(worker.projectId, yard.id);
    assert.equal(worker.siteLabel, "ZZ Hire Co, 100 Fake St, Dallas — ZZ Hire Yard");
    assert.equal(worker.trade, "Welding");
    assert.equal(worker.phone, "(214) 555-0199");
    assert.equal(worker.email, "mock.applicant@example.com");
    assert.equal(worker.payMethod, "direct_deposit");
    assert.equal(approved.text.includes(SSN), false);
    assert.equal(approved.text.includes("123456789"), false);
    assert.equal(approved.text.includes("9876543210"), false);

    const row = db.prepare("SELECT * FROM employees WHERE id = ?").get(worker.id);
    assert.equal(row.role, "employee");
    assert.equal(row.active, 1);
    assert.equal(row.company_id, company.id);
    assert.equal(row.assigned_project_id, yard.id);
    assert.equal(row.display_name, "Mock Applicant");
    assert.ok(row.pin_ciphertext);
    assert.equal(await bcrypt.compare(worker.pin, row.password_hash), true);
    assert.equal(JSON.stringify(row).includes(SSN), false);
    assert.equal(JSON.stringify(row).includes("123456789"), false);
    const employeeColumns = db.prepare("PRAGMA table_info(employees)").all().map((column) => column.name);
    for (const name of ["ssn", "ssn_ciphertext", "phone", "email", "trade", "pay_method"]) {
      assert.equal(employeeColumns.includes(name), false, name);
    }

    const linked = db
      .prepare("SELECT employee_id, ssn_ciphertext, pay_method FROM new_hire_packets WHERE application_id = ?")
      .get(applicationId);
    assert.equal(linked.employee_id, worker.id);
    assert.equal(linked.ssn_ciphertext, beforeCipher);
    assert.equal(linked.pay_method, "direct_deposit");
    const hiredRow = db.prepare("SELECT hired_at, hired_employee_id, phone, email, position FROM applications WHERE id = ?").get(applicationId);
    assert.ok(hiredRow.hired_at);
    assert.equal(hiredRow.hired_employee_id, worker.id);
    assert.equal(hiredRow.phone, "(214) 555-0199");
    assert.equal(hiredRow.email, "mock.applicant@example.com");
    assert.equal(hiredRow.position, "Welding");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worker_documents WHERE employee_id = ?").get(worker.id).n, 0);

    const login = await request(base, "/api/login", {
      method: "POST",
      body: { username: worker.username, pin: worker.pin },
    });
    assert.equal(login.response.status, 200, login.data?.error || login.text);
    assert.equal(login.data.employee.role, "employee");

    const roster = await request(base, "/api/admin/roster", { token: adminToken });
    const listed = roster.data.workers.find((person) => person.id === worker.id);
    assert.ok(listed);
    assert.equal(listed.name, "Mock Applicant");
    assert.equal(listed.companyName, "ZZ Hire Co");
    assert.equal(listed.siteLabel, "ZZ Hire Co, 100 Fake St, Dallas — ZZ Hire Yard");
    assert.equal(listed.active, true);
    assert.equal(listed.hasPacket, true);

    const packetView = await request(base, `/api/admin/applicants/${applicationId}/packet`, { token: adminToken });
    assert.equal(packetView.data.hired, true);
    assert.equal(packetView.data.employeeId, worker.id);
    assert.equal(packetView.data.w4.ssnMasked.includes(SSN), false);
    const people = await request(base, "/api/admin/applicants", { token: adminToken });
    const person = people.data.applicants.find((item) => item.id === applicationId);
    assert.equal(person.hired, true);
    assert.equal(person.email, undefined);

    const audit = db
      .prepare("SELECT after_json FROM admin_audit WHERE action = 'applicant.hire' AND target_id = ?")
      .get(applicationId);
    const after = JSON.parse(audit.after_json);
    assert.equal(after.workerId, worker.id);
    assert.equal(after.companyName, "ZZ Hire Co");
    assert.equal(after.projectName, worker.siteLabel);
    assert.equal(after.pin, undefined);
    assert.equal(audit.after_json.includes(worker.pin), false);
    assert.equal(audit.after_json.includes(SSN), false);
    assert.equal(audit.after_json.includes("9876543210"), false);

    const again = await request(base, `/api/admin/applicants/${applicationId}/approve`, {
      method: "POST",
      token: adminToken,
      body: { companyId: company.id, projectId: yard.id },
    });
    assert.equal(again.response.status, 409);
    assert.match(again.data.error, /already on the roster/i);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE username = 'mock.applicant'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees WHERE role = 'employee'").get().n, beforeWorkers + 1);

    const secondId = await completePacket(base, {
      adminToken,
      ip: "203.0.113.81",
      person: application({ fullName: "Ada Yard", email: "ada.yard@example.com", phone: "214-555-0177" }),
      form: packet({ firstName: "Ada", lastName: "Yard", ssn: "219-09-9999" }),
    });
    const plain = await request(base, `/api/admin/applicants/${secondId}/approve`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(plain.response.status, 201, plain.data?.error || plain.text);
    assert.equal(plain.data.worker.companyId, null);
    assert.equal(plain.data.worker.projectId, null);
    assert.equal(plain.data.worker.siteLabel, null);
    assert.equal(plain.data.worker.username, "ada.yard");
    const plainRow = db.prepare("SELECT company_id, assigned_project_id, active FROM employees WHERE id = ?").get(plain.data.worker.id);
    assert.equal(plainRow.company_id, null);
    assert.equal(plainRow.assigned_project_id, null);
    assert.equal(plainRow.active, 1);
  } finally {
    await harness.close();
  }
});

function cryptoId() {
  return "00000000-0000-4000-8000-000000000000";
}
