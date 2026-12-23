process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SIGNATURE_PNG = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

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
    ssn: "",
    w9: { businessName: "", taxClass: "individual", certified: false },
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
    directDeposit: { payMethod: "check_pickup" },
    emergency: { name: "Pat Example", relationship: "Sibling", phone: "214-555-0198" },
    acknowledgements: { atWill: true, truthful: true },
    signaturePng: SIGNATURE_PNG,
    ...overrides,
  };
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-flows-"));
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
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { text };
  }
  return { response, data, text };
}

async function adminLogin(harness, username = "flow.admin") {
  await createEmployee(harness.db, { username, name: "Flow Admin", pin: "correct-horse", role: "superadmin" });
  const login = await request(harness.base, "/api/login", {
    method: "POST",
    body: { username, pin: "correct-horse" },
  });
  return login.data.token;
}

test("admin can add an employee with a preset trade, a custom Other trade, or a blank trade", async () => {
  const harness = await start();
  try {
    const token = await adminLogin(harness);
    const preset = await request(harness.base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "Preset Trade", trade: "Welding" },
    });
    assert.equal(preset.response.status, 201, preset.data?.error || preset.text);
    assert.equal(preset.data.trade, "Welding");

    const custom = await request(harness.base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "Custom Trade", trade: "Other", tradeOther: "Low voltage" },
    });
    assert.equal(custom.response.status, 201, custom.data?.error || custom.text);
    assert.equal(custom.data.trade, "Low voltage");

    const blank = await request(harness.base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "Blank Trade" },
    });
    assert.equal(blank.response.status, 201, blank.data?.error || blank.text);
    assert.equal(blank.data.trade, "");

    const edited = await request(harness.base, `/api/admin/employees/${blank.data.id}/trade`, {
      method: "POST",
      token,
      body: { trade: "Plumbing" },
    });
    assert.equal(edited.response.status, 200, edited.data?.error || edited.text);
    assert.equal(edited.data.trade, "Plumbing");
  } finally {
    await harness.close();
  }
});

test("existing-employee signup saves a chosen trade or continues with a blank trade", async () => {
  const harness = await start();
  try {
    const withTrade = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.70",
      body: {
        draftId: crypto.randomUUID(),
        username: "trade.worker",
        pin: "135792",
        confirmPin: "135792",
        last4: "",
        trade: "Electrical",
      },
    });
    assert.equal(withTrade.response.status, 201, withTrade.data?.error || withTrade.text);
    const tradeRow = harness.db.prepare("SELECT trade FROM employees WHERE username = ?").get("trade.worker");
    assert.equal(tradeRow.trade, "Electrical");
    const tradeApp = harness.db.prepare("SELECT position FROM applications WHERE pending_employee_id = (SELECT id FROM employees WHERE username = ?)").get("trade.worker");
    assert.equal(tradeApp.position, "Electrical");

    const blank = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.71",
      body: {
        draftId: crypto.randomUUID(),
        username: "blank.worker",
        pin: "135792",
        confirmPin: "135792",
        last4: "",
      },
    });
    assert.equal(blank.response.status, 201, blank.data?.error || blank.text);
    const blankRow = harness.db.prepare("SELECT trade FROM employees WHERE username = ?").get("blank.worker");
    assert.equal(blankRow.trade, "");
    const blankApp = harness.db.prepare("SELECT position FROM applications WHERE pending_employee_id = (SELECT id FROM employees WHERE username = ?)").get("blank.worker");
    assert.equal(blankApp.position, "");
  } finally {
    await harness.close();
  }
});

test("new-hire packet prefills trade, accepts a blank trade, and saves a custom Other trade", async () => {
  const harness = await start();
  try {
    const token = await adminLogin(harness, "hire.flow.admin");
    const submitted = await request(harness.base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.72",
      body: application(),
    });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token,
      body: {},
    });
    const hireToken = new URL(sent.data.url).pathname.split("/").pop();
    const opened = await request(harness.base, `/api/hire/${hireToken}`);
    assert.equal(opened.data.trade, "Welding");
    assert.equal(opened.data.tradeChoice, "Welding");

    const saved = await request(harness.base, `/api/hire/${hireToken}`, {
      method: "POST",
      body: packet({ trade: "Other", tradeOther: "Fireproofing" }),
    });
    assert.equal(saved.response.status, 201, saved.data?.error || saved.text);
    const appRow = harness.db.prepare("SELECT position, position_other FROM applications WHERE id = ?").get(submitted.data.id);
    assert.equal(appRow.position, "Other");
    assert.equal(appRow.position_other, "Fireproofing");

    const viewed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, { token });
    assert.equal(viewed.data.trade, "Fireproofing");
    assert.equal(viewed.data.reviewed, false);

    const reviewed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, {
      method: "POST",
      token,
      body: {
        firstName: "Pat",
        middleInitial: "",
        lastName: "Morales",
        otherLastNames: "",
        address1: "123 Fake Street",
        address2: "",
        city: "Dallas",
        state: "TX",
        zip: "75201",
        phone: "214-555-0199",
        email: "mock.applicant@example.com",
        trade: "Plumbing",
        tradeOther: "",
        businessName: "",
        taxClass: "individual",
        emergencyName: "Pat Example",
        emergencyRelationship: "Sibling",
        emergencyPhone: "214-555-0198",
        markDone: true,
      },
    });
    assert.equal(reviewed.response.status, 200, reviewed.data?.error || reviewed.text);
    assert.equal(reviewed.data.reviewed, true);
    assert.equal(reviewed.data.trade, "Plumbing");
    assert.equal(reviewed.data.firstName, "Pat");
    assert.match(reviewed.data.reviewedBy, /Flow Admin|hire.flow.admin/);

    const listed = await request(harness.base, "/api/admin/applicants", { token });
    const person = listed.data.applicants.find((item) => item.id === submitted.data.id);
    assert.equal(person.packetReviewed, true);

    const again = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, {
      method: "POST",
      token,
      body: {
        firstName: "Pat",
        lastName: "Morales",
        address1: "123 Fake Street",
        city: "Dallas",
        state: "TX",
        zip: "75201",
        trade: "Welding",
        emergencyName: "Pat Example",
        emergencyRelationship: "Sibling",
        emergencyPhone: "214-555-0198",
        markDone: true,
      },
    });
    assert.equal(again.response.status, 200, again.data?.error || again.text);
    assert.equal(again.data.trade, "Welding");
    assert.equal(again.data.reviewed, true);
  } finally {
    await harness.close();
  }
});

test("an admin can create a company by name, add a site, and place a roster worker", async () => {
  const harness = await start();
  try {
    const token = await adminLogin(harness, "place.admin");
    const company = await request(harness.base, "/api/admin/companies", {
      method: "POST",
      token,
      body: { name: "Unity" },
    });
    assert.equal(company.response.status, 201, company.data?.error || company.text);
    assert.equal(company.data.name, "Unity");

    const site = await request(harness.base, "/api/admin/projects", {
      method: "POST",
      token,
      body: { companyId: company.data.id, name: "100 Main St, Dallas" },
    });
    assert.equal(site.response.status, 201, site.data?.error || site.text);
    assert.equal(site.data.companyId, company.data.id);

    const worker = await request(harness.base, "/api/admin/employees", {
      method: "POST",
      token,
      body: { name: "Casey Crew", trade: "Welding" },
    });
    assert.equal(worker.response.status, 201, worker.data?.error || worker.text);

    const placed = await request(harness.base, `/api/admin/employees/${worker.data.id}/place`, {
      method: "POST",
      token,
      body: {
        companyId: company.data.id,
        projectId: site.data.id,
        trade: "Welding",
        hourlyRate: 28.5,
      },
    });
    assert.equal(placed.response.status, 200, placed.data?.error || placed.text);

    const roster = await request(harness.base, "/api/admin/roster", { token });
    const listed = roster.data.workers.find((item) => item.id === worker.data.id);
    assert.equal(listed.companyId, company.data.id);
    assert.equal(listed.projectId, site.data.id);
    assert.equal(listed.trade, "Welding");
    assert.equal(listed.hourlyRate, 28.5);

    const companies = await request(harness.base, "/api/admin/companies?scope=all", { token });
    const unity = companies.data.companies.find((item) => item.id === company.data.id);
    assert.equal(unity.sites.some((item) => item.id === site.data.id), true);

    const removed = await request(harness.base, `/api/admin/employees/${worker.data.id}/place`, {
      method: "POST",
      token,
      body: { companyId: "", projectId: "" },
    });
    assert.equal(removed.response.status, 200, removed.data?.error || removed.text);
    const after = await request(harness.base, `/api/admin/employees/${worker.data.id}`, { token });
    assert.equal(after.data.companyId, null);
    assert.equal(after.data.projectId, null);
  } finally {
    await harness.close();
  }
});
