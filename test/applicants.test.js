process.env.FIELD_ENCRYPTION_KEY = "ab".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee } from "../server/accounts.js";
import { allowApplication, APPLY_LIMIT, getApplicant, listApplicants, POSITIONS, saveApplication } from "../server/applicants.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

const baseApplication = {
  position: "Welding",
  yearsExperience: 8,
  ownTools: "partial",
  driversLicense: "yes",
  certifications: "OSHA 10",
  willingToTravel: "no",
  preferredLanguage: "spanish",
  fullName: "Mock Applicant",
  phone: "214-555-0199",
  email: "Mock.Applicant@Example.com",
  city: "Dallas",
  state: "tx",
  address1: "123 Fake Street",
  address2: "",
  zip: "75201",
  availabilityStart: "2026-12-15",
  emergency: { name: "Pat Example", relationship: "Sibling", phone: "214-555-0198" },
  workHistory: [
    { company: "Fake Metal Co", role: "Welder", dates: "2022-2024", duties: "Shop welding" },
  ],
  references: [
    { name: "Pat Example", phone: "214-555-0101", relationship: "Foreman", company: "Fake Metal Co" },
    { name: "Sam Example", phone: "(214) 555-0102", relationship: "Coworker", company: "Fake Metal Co" },
  ],
  consent: true,
};

function sample(overrides = {}) {
  return { ...structuredClone(baseApplication), ...overrides };
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-apply-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, { trustProxy: true });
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
  return { response, data, text };
}

function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-apply-db-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  return {
    db,
    close() {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("application rate limit is 8 calls per 15 minutes for one address", () => {
  const key = `test-${crypto.randomUUID()}`;
  const startAt = Date.parse("2026-12-11T00:00:00.000Z");
  for (let i = 0; i < APPLY_LIMIT; i += 1) assert.equal(allowApplication(key, startAt + i).ok, true);
  const blocked = allowApplication(key, startAt + APPLY_LIMIT);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfter > 0);
  assert.equal(allowApplication(key, startAt + 15 * 60 * 1000).ok, true);
});

test("a valid application is stored and a bad one is rejected", async () => {
  const harness = openTempDb();
  const { db } = harness;
  try {
    const columns = db.prepare("PRAGMA table_info(applications)").all().map((column) => column.name);
    assert.equal(columns.includes("ssn"), false);
    assert.equal(columns.includes("date_of_birth"), false);
    assert.equal(columns.includes("dob"), false);
    assert.doesNotMatch(columns.join(","), /ssn|birth|dob|bank|routing|passport/i);
    assert.ok(columns.includes("full_name"));
    assert.ok(columns.includes("phone"));
    assert.ok(columns.includes("work_history_json"));

    const saved = saveApplication(db, sample(), new Date("2026-12-11T18:00:00.000Z"));
    const row = db.prepare("SELECT * FROM applications WHERE id = ?").get(saved.id);
    assert.equal(row.full_name, "Mock Applicant");
    assert.equal(row.position, "Welding");
    assert.equal(row.years_experience, 8);
    assert.equal(row.phone, "(214) 555-0199");
    assert.equal(row.email, "mock.applicant@example.com");
    assert.equal(row.city, "Dallas");
    assert.equal(row.state, "TX");
    assert.equal(row.own_tools, "partial");
    assert.equal(row.drivers_license, "yes");
    assert.equal(row.preferred_language, "spanish");
    assert.equal(row.consent, 1);
    assert.equal(JSON.parse(row.references_json)[1].phone, "(214) 555-0102");
    assert.equal(JSON.stringify(row).includes("000-00-0000"), false);

    const older = saveApplication(
      db,
      sample({ fullName: "Older Applicant", phone: "214-555-0130" }),
      new Date("2026-12-01T18:00:00.000Z"),
    );
    const listed = listApplicants(db);
    assert.equal(listed.applicants[0].fullName, "Mock Applicant");
    assert.equal(listed.applicants[0].position, "Welding");
    assert.equal(listed.applicants[0].yearsExperience, 8);
    assert.equal(listed.applicants[1].id, older.id);
    assert.match(listed.applicants[0].submittedCentral, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} CT$/);

    const detail = getApplicant(db, saved.id);
    assert.equal(detail.positionLabel, "Welding");
    assert.equal(detail.workHistory[0].company, "Fake Metal Co");
    assert.equal(detail.references.length, 2);
    assert.equal(detail.consent, true);
    assert.equal(detail.ssn, undefined);
    assert.equal(detail.dateOfBirth, undefined);

    const other = saveApplication(db, sample({ position: "Other", positionOther: "Low voltage" }));
    assert.equal(getApplicant(db, other.id).positionLabel, "Other: Low voltage");

    for (const position of POSITIONS) {
      if (position === "Other") continue;
      saveApplication(db, sample({ position, fullName: `Mock ${position}` }));
    }

    const missingName = sample();
    delete missingName.fullName;
    await assert.rejects(async () => saveApplication(db, missingName), /Full name is required/);
    await assert.rejects(async () => saveApplication(db, sample({ email: "not-an-email" })), /valid email/i);
    await assert.rejects(async () => saveApplication(db, sample({ phone: "555" })), /10-digit/);
    await assert.rejects(async () => saveApplication(db, sample({ position: "Roofer" })), /Choose a position/);
    await assert.rejects(async () => saveApplication(db, sample({ yearsExperience: 61 })), /0 to 60/);
    await assert.rejects(async () => saveApplication(db, sample({ yearsExperience: -1 })), /0 to 60/);
    await assert.rejects(async () => saveApplication(db, sample({ yearsExperience: 8.5 })), /whole number/);
    await assert.rejects(async () => saveApplication(db, sample({ yearsExperience: "8" })), /whole number/);
    await assert.rejects(async () => saveApplication(db, sample({ ownTools: "maybe" })), /own tools/i);
    await assert.rejects(async () => saveApplication(db, sample({ consent: false })), /accurate/);
    const oneReference = saveApplication(db, sample({ references: sample().references.slice(0, 1) }));
    assert.equal(getApplicant(db, oneReference.id).references.length, 1);
    await assert.rejects(
      async () => saveApplication(db, sample({ workHistory: [{}, {}, {}, {}] })),
      /up to three/,
    );
    await assert.rejects(async () => saveApplication(db, sample({ state: "ZZ" })), /state/i);
    await assert.rejects(async () => saveApplication(db, sample({ availabilityStart: "2026-02-31" })), /not a real date/);
    await assert.rejects(
      async () => saveApplication(db, sample({ position: "Other" })),
      /other work/i,
    );
    const withSsn = sample({ ssn: "000-00-0000", dateOfBirth: "1990-01-01", bankAccount: "000123" });
    await assert.rejects(async () => saveApplication(db, withSsn), /not part of this application/);
    const nested = sample();
    nested.references[0].ssn = "000-00-0000";
    await assert.rejects(async () => saveApplication(db, nested), /not part of this application/);
    assert.equal(JSON.stringify(db.prepare("SELECT * FROM applications").all()).includes("000-00-0000"), false);
    await assert.rejects(async () => getApplicant(db, crypto.randomUUID()), /not found/i);
  } finally {
    harness.close();
  }
});

test("zero references are stored, a partial reference is rejected, and more than three are rejected", async () => {
  const harness = openTempDb();
  const { db } = harness;
  try {
    const none = saveApplication(db, sample({ references: [] }));
    const detail = getApplicant(db, none.id);
    assert.deepEqual(detail.references, []);
    assert.equal(detail.fullName, "Mock Applicant");

    await assert.rejects(
      async () => saveApplication(db, sample({
        references: [{ name: "Pat Example", phone: "214-555-0101", relationship: "Foreman", company: "" }],
      })),
      /Reference 1 company is required/,
    );
    await assert.rejects(
      async () => saveApplication(db, sample({
        references: [
          { name: "Pat Example", phone: "214-555-0101", relationship: "Foreman", company: "Fake Metal Co" },
          { name: "Sam Example", phone: "214-555-0102", relationship: "Coworker", company: "Fake Metal Co" },
          { name: "Alex Example", phone: "214-555-0103", relationship: "Supervisor", company: "Fake Metal Co" },
          { name: "Jordan Example", phone: "214-555-0104", relationship: "Lead", company: "Fake Metal Co" },
        ],
      })),
      /up to three/,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM applications").get().n, 1);
  } finally {
    harness.close();
  }
});

test("submit is public, the list is admin-only, and no login is created", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const home = await request(base, "/");
    assert.match(home.text, /New to Airmazterz\? Apply here/);
    assert.match(home.text, /href="\/apply"/);

    const applyPage = await request(base, "/apply");
    assert.equal(applyPage.response.status, 200);
    assert.match(applyPage.text, /Commercial HVAC/);
    assert.match(applyPage.text, /Class A CDL Driver/);
    assert.match(applyPage.text, /Heavy Equipment Operator/);
    assert.match(applyPage.text, /src="\/apply\.js"/);
    assert.doesNotMatch(applyPage.text, /src="\/app\.js"/);
    assert.doesNotMatch(applyPage.text, /name="ssn"/);
    assert.doesNotMatch(applyPage.text, /name="routingNumber"/);
    assert.doesNotMatch(applyPage.text, /name="accountNumber"/);
    assert.match(applyPage.text, /Emergency contact/);
    assert.doesNotMatch(applyPage.text, /type="file"/);
    assert.equal((applyPage.text.match(/type="date"/g) || []).length, 1);

    const shell = await request(base, "/admin/applicants");
    assert.equal(shell.response.status, 200);
    assert.match(shell.text, /applicants\.js/);
    assert.doesNotMatch(shell.text, /Mock Applicant/);
    const script = await request(base, "/applicants.js");
    assert.match(script.text, /role !== "admin"/);
    assert.match(script.text, /location\.replace\("\/"\)/);
    const adminHome = await request(base, "/admin");
    assert.match(adminHome.text, /href="\/admin\/applicants"/);

    const employeesBefore = db.prepare("SELECT COUNT(*) AS n FROM employees").get().n;
    const auditsBefore = db.prepare("SELECT COUNT(*) AS n FROM admin_audit").get().n;
    await createEmployee(db, { username: "test.admin", name: "Test Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(db, { username: "test.crew", name: "Test Crew", pin: "246810" });
    const auditsAfterSetup = db.prepare("SELECT COUNT(*) AS n FROM admin_audit").get().n;

    const empty = await request(base, "/api/apply", { method: "POST", ip: "203.0.113.22", body: {} });
    assert.equal(empty.response.status, 400);
    assert.match(empty.data.error, /position/i);

    const badEmail = await request(base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.23",
      body: sample({ email: "nope" }),
    });
    assert.equal(badEmail.response.status, 400);
    assert.match(badEmail.data.error, /email/i);

    const badPhone = await request(base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.24",
      body: sample({ phone: "123" }),
    });
    assert.equal(badPhone.response.status, 400);
    assert.match(badPhone.data.error, /phone/i);

    const sensitive = await request(base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.25",
      body: sample({ ssn: "000-00-0000", dateOfBirth: "1990-01-01" }),
    });
    assert.equal(sensitive.response.status, 400);
    assert.equal(JSON.stringify(sensitive.data).includes("000-00-0000"), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM applications").get().n, 0);

    const submitted = await request(base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.21",
      body: sample(),
    });
    assert.equal(submitted.response.status, 201);
    assert.equal(submitted.data.ok, true);
    assert.equal(submitted.data.token, undefined);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM applications").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM employees").get().n, employeesBefore + 2);
    const sessionsAfterLoginPrep = db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n;

    const anon = await request(base, "/api/admin/applicants");
    assert.equal(anon.response.status, 401);
    const anonDetail = await request(base, `/api/admin/applicants/${submitted.data.id}`);
    assert.equal(anonDetail.response.status, 401);

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.40",
      body: { username: "test.crew", pin: "246810" },
    });
    assert.equal(crewLogin.response.status, 200);
    const crew = await request(base, "/api/admin/applicants", { token: crewLogin.data.token });
    assert.equal(crew.response.status, 403);
    assert.equal(crew.data.error, "Administrator login required.");
    const crewDetail = await request(base, `/api/admin/applicants/${submitted.data.id}`, {
      token: crewLogin.data.token,
    });
    assert.equal(crewDetail.response.status, 403);
    assert.equal(JSON.stringify(crew.data).includes("Mock Applicant"), false);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.41",
      body: { username: "test.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    const list = await request(base, "/api/admin/applicants", { token: adminLogin.data.token });
    assert.equal(list.response.status, 200);
    assert.equal(list.data.applicants.length, 1);
    assert.equal(list.data.applicants[0].fullName, "Mock Applicant");
    assert.equal(list.data.applicants[0].position, "Welding");
    assert.equal(list.data.applicants[0].yearsExperience, 8);
    assert.equal(list.data.applicants[0].phone, "(214) 555-0199");
    assert.equal(list.data.applicants[0].email, undefined);

    const detail = await request(base, `/api/admin/applicants/${submitted.data.id}`, {
      token: adminLogin.data.token,
    });
    assert.equal(detail.response.status, 200);
    assert.equal(detail.data.email, "mock.applicant@example.com");
    assert.equal(detail.data.cityState, "Dallas, TX");
    assert.equal(detail.data.workHistory[0].duties, "Shop welding");
    assert.equal(detail.data.references.length, 2);
    assert.equal(detail.data.ssn, undefined);
    assert.equal(detail.data.dateOfBirth, undefined);
    const missing = await request(base, `/api/admin/applicants/${crypto.randomUUID()}`, {
      token: adminLogin.data.token,
    });
    assert.equal(missing.response.status, 404);

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit").get().n, auditsAfterSetup);
    assert.ok(auditsAfterSetup >= auditsBefore);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, sessionsAfterLoginPrep + 2);
  } finally {
    await harness.close();
  }
});

test("too many applications from one address are rejected", async () => {
  const harness = await start();
  try {
    const ip = "203.0.113.77";
    for (let i = 0; i < APPLY_LIMIT; i += 1) {
      const attempt = await request(harness.base, "/api/apply", { method: "POST", ip, body: {} });
      assert.equal(attempt.response.status, 400, `attempt ${i + 1}`);
    }
    const blocked = await request(harness.base, "/api/apply", { method: "POST", ip, body: sample() });
    assert.equal(blocked.response.status, 429);
    assert.match(blocked.data.error, /Too many applications/);
    assert.ok(Number(blocked.response.headers.get("retry-after")) > 0);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM applications").get().n, 0);
  } finally {
    await harness.close();
  }
});
