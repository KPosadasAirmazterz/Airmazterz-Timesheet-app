import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import {
  DEFAULT_RETENTION_YEARS,
  addYears,
  deleteExpiredRecords,
  getRetention,
  i9EligibleOn,
  listExpired,
  recordEligibleOn,
} from "../server/retention.js";
import { actionLabel } from "../public/activity-text.js";
import { deletionBody } from "../public/retention-confirm.js";

const NOW = new Date("2026-12-14T18:00:00.000Z");
const HIRE = "2024-01-15T00:00:00.000Z";
const EXIT = "2025-06-01T00:00:00.000Z";

function auditBlob(db) {
  return db
    .prepare("SELECT before_json, after_json FROM admin_audit")
    .all()
    .map((row) => `${row.before_json || ""}\n${row.after_json || ""}`)
    .join("\n");
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-retain-"));
  const uploadDir = path.join(dir, "uploads");
  fs.mkdirSync(uploadDir);
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, { uploadDir });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    uploadDir,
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
  if (text) data = JSON.parse(text);
  return { response, data };
}

async function login(base, username, pin) {
  return request(base, "/api/login", { method: "POST", body: { username, pin } });
}

function insertApplication(db, { id, createdAt, fullName, phone, email, history }) {
  db.prepare(
    `INSERT INTO applications (
       id, created_at, position, position_other, years_experience, own_tools,
       drivers_license, certifications, willing_to_travel, preferred_language,
       full_name, phone, email, city, state, availability_start,
       work_history_json, references_json, consent,
       address1, address2, postal_zip, emergency_name, emergency_relationship, emergency_phone
     ) VALUES (
       ?, ?, 'Welding', '', 4, 'yes',
       'no', '', 'no', 'english',
       ?, ?, ?, 'Dallas', 'TX', '2020-01-01',
       ?, '[]', 1,
       '1 Fake St', '', '75201', 'Pat Example', 'Sibling', '214-555-0100'
     )`,
  ).run(id, createdAt, fullName, phone, email, history);
}

function insertPacket(db, { id, applicationId, employeeId, signature, ssn, routing }) {
  db.prepare(
    `INSERT INTO new_hire_packets (
       id, application_id, employee_id, created_at, signed_at, signature_name,
       first_name, middle_initial, last_name, other_last_names,
       address1, address2, postal_city, postal_state, postal_zip,
       ssn_ciphertext, dob_ciphertext,
       filing_status, w4_exempt, step2, step3_children, step3_other_dependents,
       step3_other_credits_cents, step3_total_cents, step4a_cents, step4b_cents, step4c_cents,
       citizenship, work_auth_until, i9_document,
       passport_country, preparer_used, preparer_first_name, preparer_last_name,
       preparer_address1, preparer_address2, preparer_city, preparer_state, preparer_zip, preparer_signature,
       bank_name, routing_ciphertext, account_ciphertext, account_type,
       deposit_ack, packet_ack, ack_version,
       emergency_name, emergency_relationship, emergency_phone, w4_revision, i9_revision
     ) VALUES (
       ?, ?, ?, '2020-01-02T00:00:00.000Z', '2020-01-02T00:00:00.000Z', ?,
       'ZZ', '', 'TEST', '',
       '1 Fake St', '', 'Dallas', 'TX', '75201',
       ?, 'ciphertext-dob-zztest',
       'single', 0, 'none', 0, 0,
       0, 0, 0, 0, 0,
       'citizen', '', 'none',
       '', 0, '', '',
       '', '', '', '', '', '',
       'ZZ TEST Bank', ?, 'ciphertext-account-zztest', 'checking',
       1, 1, 'placeholder-1',
       'Pat Example', 'Sibling', '214-555-0100', '2026', '01/20/25'
     )`,
  ).run(id, applicationId, employeeId, signature, ssn, routing);
}

test("the retention period defaults to 4 years and saving it is logged", async () => {
  assert.equal(DEFAULT_RETENTION_YEARS, 4);
  assert.equal(actionLabel("retention.save"), "Saved retention period");
  const memory = openDatabase(":memory:");
  assert.deepEqual(getRetention(memory), { years: 4, isDefault: true, taxWarning: false });
  memory.close();

  const harness = await start();
  try {
    await createEmployee(harness.db, {
      username: "zztest.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(harness.db, { username: "zztest.crew", name: "Crew Person", pin: "246810" });
    const admin = await login(harness.base, "zztest.admin", "correct-horse");
    const crew = await login(harness.base, "zztest.crew", "246810");
    assert.equal(admin.response.status, 200);

    const forbidden = await request(harness.base, "/api/admin/retention", { token: crew.data.token });
    assert.equal(forbidden.response.status, 403);

    const first = await request(harness.base, "/api/admin/retention", { token: admin.data.token });
    assert.equal(first.response.status, 200);
    assert.equal(first.data.years, 4);
    assert.equal(first.data.isDefault, true);
    assert.equal(first.data.taxWarning, false);
    assert.deepEqual(first.data.records, []);

    const shorter = await request(harness.base, "/api/admin/retention", {
      method: "POST",
      token: admin.data.token,
      body: { years: 3 },
    });
    assert.equal(shorter.response.status, 200);
    assert.equal(shorter.data.years, 3);
    assert.equal(shorter.data.taxWarning, true);
    const saved = harness.db.prepare("SELECT value FROM app_settings WHERE key = 'retention_years'").get();
    assert.equal(saved.value, "3");
    const audit = harness.db
      .prepare("SELECT before_json, after_json FROM admin_audit WHERE action = 'retention.save'")
      .get();
    assert.deepEqual(JSON.parse(audit.before_json), { years: 4 });
    assert.deepEqual(JSON.parse(audit.after_json), { years: 3 });

    const restored = await request(harness.base, "/api/admin/retention", {
      method: "POST",
      token: admin.data.token,
      body: { years: 4 },
    });
    assert.equal(restored.data.years, 4);
    assert.equal(restored.data.taxWarning, false);

    const fraction = await request(harness.base, "/api/admin/retention", {
      method: "POST",
      token: admin.data.token,
      body: { years: 3.5 },
    });
    assert.equal(fraction.response.status, 400);
    assert.equal(fraction.data.error, "Enter a whole number of years from 1 to 25.");
    assert.equal(getRetention(harness.db).years, 4);
  } finally {
    await harness.close();
  }
});

test("eligibility counts former workers from deactivation, applicants from the application, and holds Form I-9", () => {
  assert.equal(addYears(HIRE, 3), "2027-01-15T00:00:00.000Z");
  assert.equal(addYears(EXIT, 1), "2026-06-01T00:00:00.000Z");
  assert.equal(i9EligibleOn(HIRE, EXIT), "2027-01-15T00:00:00.000Z");
  assert.equal(
    recordEligibleOn({
      anchor: EXIT,
      retentionYears: 1,
      hasI9: true,
      hireDate: HIRE,
      terminationDate: EXIT,
    }),
    "2027-01-15T00:00:00.000Z",
  );
  assert.equal(
    recordEligibleOn({
      anchor: EXIT,
      retentionYears: 4,
      hasI9: true,
      hireDate: HIRE,
      terminationDate: EXIT,
    }),
    "2029-06-01T00:00:00.000Z",
  );
  assert.equal(
    recordEligibleOn({
      anchor: "2022-03-01T00:00:00.000Z",
      retentionYears: 4,
      hasI9: true,
      hireDate: null,
      terminationDate: null,
    }),
    "2026-03-01T00:00:00.000Z",
  );
  assert.equal(recordEligibleOn({ anchor: null, retentionYears: 4, hasI9: false }), null);

  const db = openDatabase(":memory:");
  const oldApplicant = crypto.randomUUID();
  const recentApplicant = crypto.randomUUID();
  const activeId = crypto.randomUUID();
  insertApplication(db, {
    id: oldApplicant,
    createdAt: "2018-01-01T00:00:00.000Z",
    fullName: "ZZ TEST Applicant",
    phone: "214-555-0198",
    email: "zztest.applicant@example.com",
    history: "[]",
  });
  insertPacket(db, {
    id: crypto.randomUUID(),
    applicationId: oldApplicant,
    employeeId: null,
    signature: "ZZ TEST Applicant",
    ssn: "ciphertext-ssn-applicant",
    routing: "ciphertext-routing-applicant",
  });
  insertApplication(db, {
    id: recentApplicant,
    createdAt: "2026-01-01T00:00:00.000Z",
    fullName: "ZZ TEST Recent",
    phone: "214-555-0197",
    email: "zztest.recent@example.com",
    history: "[]",
  });

  const activeApp = crypto.randomUUID();
  db.prepare(
    `INSERT INTO employees (
       id, username, display_name, password_hash, role, active, created_at, hired_at
     ) VALUES (?, 'zztest.active', 'ZZ TEST Active', 'hash', 'employee', 1, ?, ?)`,
  ).run(activeId, "2015-01-01T00:00:00.000Z", "2015-01-01T00:00:00.000Z");
  insertApplication(db, {
    id: activeApp,
    createdAt: "2015-01-01T00:00:00.000Z",
    fullName: "ZZ TEST Active",
    phone: "214-555-0196",
    email: "zztest.active@example.com",
    history: "[]",
  });
  insertPacket(db, {
    id: crypto.randomUUID(),
    applicationId: activeApp,
    employeeId: activeId,
    signature: "ZZ TEST Active",
    ssn: "ciphertext-ssn-active",
    routing: "ciphertext-routing-active",
  });

  const heldId = crypto.randomUUID();
  const heldApp = crypto.randomUUID();
  db.prepare(
    `INSERT INTO employees (
       id, username, display_name, password_hash, role, active, created_at, hired_at, deactivated_at
     ) VALUES (?, 'zztest.held', 'ZZ TEST Held', 'hash', 'employee', 0, ?, ?, ?)`,
  ).run(heldId, HIRE, HIRE, EXIT);
  insertApplication(db, {
    id: heldApp,
    createdAt: "2023-01-01T00:00:00.000Z",
    fullName: "ZZ TEST Held",
    phone: "214-555-0195",
    email: "zztest.held@example.com",
    history: "[]",
  });
  insertPacket(db, {
    id: crypto.randomUUID(),
    applicationId: heldApp,
    employeeId: heldId,
    signature: "ZZ TEST Held",
    ssn: "ciphertext-ssn-held",
    routing: "ciphertext-routing-held",
  });

  const atFour = listExpired(db, 4, NOW).map((record) => record.id);
  assert.ok(atFour.includes(`application:${oldApplicant}`));
  assert.equal(atFour.includes(`application:${recentApplicant}`), false);
  assert.equal(atFour.includes(`employee:${activeId}`), false);
  assert.equal(atFour.includes(`application:${activeApp}`), false);
  assert.equal(atFour.includes(`employee:${heldId}`), false);

  const atOne = listExpired(db, 1, NOW).map((record) => record.id);
  assert.ok(atOne.includes(`application:${oldApplicant}`));
  assert.equal(atOne.includes(`employee:${heldId}`), false);
  const heldDirect = recordEligibleOn({
    anchor: EXIT,
    retentionYears: 1,
    hasI9: true,
    hireDate: HIRE,
    terminationDate: EXIT,
  });
  assert.ok(heldDirect > NOW.toISOString());
  db.close();
});

test("deletion asks for confirmation, removes personal fields, and keeps hours and pay rates", async () => {
  assert.equal(deletionBody(null, true), null);
  assert.equal(deletionBody({ recordId: "employee:x" }, false), null);
  const ready = deletionBody({ recordId: "employee:11111111-1111-1111-1111-111111111111" }, true);
  assert.deepEqual(ready, { confirm: true, recordId: "employee:11111111-1111-1111-1111-111111111111" });
  assert.equal(actionLabel("retention.delete"), "Deleted expired personal data");

  const harness = await start();
  const { db, base, uploadDir } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "zztest.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, {
      username: "zztest.former",
      name: "ZZ TEST Former",
      pin: "135790",
    });
    const project = createProject(db, { name: "TEST Yard" });
    const applicationId = crypto.randomUUID();
    const packetId = crypto.randomUUID();
    insertApplication(db, {
      id: applicationId,
      createdAt: "2018-01-01T00:00:00.000Z",
      fullName: "ZZ TEST Former",
      phone: "214-555-0177",
      email: "zztest.former@example.com",
      history: JSON.stringify([{ employer: "ZZ TEST Metal" }]),
    });
    insertPacket(db, {
      id: packetId,
      applicationId,
      employeeId: worker.id,
      signature: "ZZ TEST Former",
      ssn: "ciphertext-ssn-zztest-former",
      routing: "ciphertext-routing-zztest",
    });
    db.prepare(
      "UPDATE employees SET active = 0, hired_at = ?, deactivated_at = ? WHERE id = ?",
    ).run("2016-01-01T00:00:00.000Z", "2019-01-01T00:00:00.000Z", worker.id);
    const punchId = crypto.randomUUID();
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, in_lat, in_lng, in_reason, out_status
       ) VALUES (?, ?, ?, '2018-06-04T14:00:00.000Z', '2018-06-04T22:15:00.000Z', 8.25, 'captured', 32.7767, -96.797, 'ZZ TEST was at the gate', 'captured')`,
    ).run(punchId, worker.id, project.id);
    db.prepare(
      `INSERT INTO pay_rates (id, employee_id, hourly_rate, effective_date, created_at)
       VALUES (?, ?, 27.5, '2018-01-01', '2018-01-01T00:00:00.000Z')`,
    ).run(crypto.randomUUID(), worker.id);
    const openSheet = crypto.randomUUID();
    const lockedSheet = crypto.randomUUID();
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at
       ) VALUES (?, ?, ?, '2018-06-10', 'Alex Foreman', 'ZZ TEST private note', 'ZZ TEST Open Sig', '2018-06-10', '2018-06-10', 8.25, 0, 8.25, '[]', '2018-06-10T00:00:00.000Z')`,
    ).run(openSheet, worker.id, project.id);
    db.prepare(
      `INSERT INTO timesheets (
         id, employee_id, project_id, week_ending, foreman, notes, signature, signature_date,
         date_submitted, regular_hours, overtime_hours, total_hours, days_json, submitted_at, approved_at
       ) VALUES (?, ?, ?, '2018-06-03', 'Alex Foreman', '', 'Alex Foreman', '2018-06-03', '2018-06-03', 8, 0, 8, '[]', '2018-06-03T00:00:00.000Z', '2018-06-03T12:00:00.000Z')`,
    ).run(lockedSheet, worker.id, project.id);
    db.prepare(
      `INSERT INTO login_attempts (username, employee_id, client_key, success, user_agent, created_at)
       VALUES ('zztest.former', ?, 'client', 1, 'ZZ-TEST-AGENT', '2018-06-04T00:00:00.000Z')`,
    ).run(worker.id);
    db.prepare(
      `INSERT INTO sessions (id, token_hash, employee_id, created_at, expires_at)
       VALUES (?, 'zz-test-session-hash', ?, '2018-06-04T00:00:00.000Z', '2018-06-05T00:00:00.000Z')`,
    ).run(crypto.randomUUID(), worker.id);
    db.prepare(
      `INSERT INTO passkeys (
         id, employee_id, credential_id, public_key, sign_count, device_label, transports, created_at
       ) VALUES (?, ?, 'zz-test-credential', ?, 0, 'ZZ TEST Phone', '[]', '2018-06-04T00:00:00.000Z')`,
    ).run(crypto.randomUUID(), worker.id, Buffer.from("zz-test-public-key"));
    db.prepare(
      `INSERT INTO webauthn_challenges (id, employee_id, challenge, kind, created_at, expires_at)
       VALUES (?, ?, 'zz-test-challenge', 'authentication', '2018-06-04T00:00:00.000Z', '2018-06-04T00:05:00.000Z')`,
    ).run(crypto.randomUUID(), worker.id);
    db.prepare(
      `INSERT INTO new_hire_links (id, application_id, token_hash, created_at, expires_at, created_by)
       VALUES (?, ?, 'zz-test-link-hash', '2018-01-01T00:00:00.000Z', '2018-01-08T00:00:00.000Z', 'office')`,
    ).run(crypto.randomUUID(), applicationId);
    const storedName = "11111111-1111-4111-8111-111111111111.pdf";
    fs.writeFileSync(path.join(uploadDir, storedName), "ZZ TEST license file");
    db.prepare(
      `INSERT INTO worker_documents (
         id, employee_id, document_type, stored_name, original_name, content_type, size_bytes, uploaded_by, uploaded_at, central_time
       ) VALUES (?, ?, 'drivers_license', ?, 'ZZ TEST License.pdf', 'application/pdf', 20, 'office', '2018-06-04T00:00:00.000Z', '2018-06-03 19:00:00 CT')`,
    ).run(crypto.randomUUID(), worker.id, storedName);

    const signedIn = await login(base, "zztest.admin", "correct-horse");
    const token = signedIn.data.token;
    const listed = await request(base, "/api/admin/retention", { token });
    const recordId = `employee:${worker.id}`;
    assert.equal(listed.data.records.some((record) => record.id === recordId), true);
    assert.equal(JSON.stringify(listed.data.records).includes("214-555-0177"), false);
    assert.equal(JSON.stringify(listed.data.records).includes("ciphertext-ssn-zztest-former"), false);

    const unconfirmed = await request(base, "/api/admin/retention/delete", {
      method: "POST",
      token,
      body: { recordId },
    });
    assert.equal(unconfirmed.response.status, 400);
    assert.equal(unconfirmed.data.error, "Confirm the deletion before expired records are removed.");
    assert.equal(db.prepare("SELECT full_name FROM applications WHERE id = ?").get(applicationId).full_name, "ZZ TEST Former");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets WHERE id = ?").get(packetId).n, 1);

    const typedNo = await request(base, "/api/admin/retention/delete", {
      method: "POST",
      token,
      body: { confirm: "yes", recordId },
    });
    assert.equal(typedNo.response.status, 400);
    assert.equal(db.prepare("SELECT display_name FROM employees WHERE id = ?").get(worker.id).display_name, "ZZ TEST Former");

    const removed = await request(base, "/api/admin/retention/delete", {
      method: "POST",
      token,
      body: deletionBody({ recordId }, true),
    });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.data.deleted, 1);
    assert.equal(removed.data.records[0].id, recordId);
    assert.ok(removed.data.records[0].fields.includes("full_name"));
    assert.ok(removed.data.records[0].fields.includes("ssn_ciphertext"));
    assert.ok(removed.data.records[0].fields.includes("in_lat"));
    assert.equal(removed.data.records[0].fields.includes("hourly_rate"), false);
    assert.equal(JSON.stringify(removed.data).includes("ZZ TEST Former"), false);
    assert.equal(JSON.stringify(removed.data).includes("ciphertext-ssn-zztest-former"), false);

    const application = db.prepare("SELECT full_name, phone, email, work_history_json FROM applications WHERE id = ?").get(applicationId);
    assert.equal(application.full_name, "Removed applicant");
    assert.equal(application.phone, "");
    assert.equal(application.email, "");
    assert.equal(application.work_history_json, "[]");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets WHERE id = ?").get(packetId).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM new_hire_links WHERE application_id = ?").get(applicationId).n, 0);

    const person = db.prepare("SELECT display_name, username, password_hash FROM employees WHERE id = ?").get(worker.id);
    assert.equal(person.display_name, "Former worker");
    assert.match(person.username, /^removed/);
    assert.equal(person.password_hash, "removed");
    assert.notEqual(person.username, "zztest.former");

    const punch = db.prepare("SELECT hours, clock_in_at, clock_out_at, in_lat, in_lng, in_reason FROM punches WHERE id = ?").get(punchId);
    assert.equal(punch.hours, 8.25);
    assert.equal(punch.clock_in_at, "2018-06-04T14:00:00.000Z");
    assert.equal(punch.clock_out_at, "2018-06-04T22:15:00.000Z");
    assert.equal(punch.in_lat, null);
    assert.equal(punch.in_lng, null);
    assert.equal(punch.in_reason, null);
    const rate = db.prepare("SELECT hourly_rate, effective_date FROM pay_rates WHERE employee_id = ?").get(worker.id);
    assert.equal(rate.hourly_rate, 27.5);
    assert.equal(rate.effective_date, "2018-01-01");
    const open = db.prepare("SELECT signature, notes, regular_hours, overtime_hours, total_hours FROM timesheets WHERE id = ?").get(openSheet);
    assert.equal(open.signature, "");
    assert.equal(open.notes, "");
    assert.equal(open.regular_hours, 8.25);
    assert.equal(open.overtime_hours, 0);
    assert.equal(open.total_hours, 8.25);
    const locked = db.prepare("SELECT signature, total_hours, approved_at FROM timesheets WHERE id = ?").get(lockedSheet);
    assert.equal(locked.signature, "Alex Foreman");
    assert.equal(locked.total_hours, 8);
    assert.equal(locked.approved_at, "2018-06-03T12:00:00.000Z");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE employee_id = ?").get(worker.id).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE employee_id = ?").get(worker.id).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM passkeys WHERE employee_id = ?").get(worker.id).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM webauthn_challenges WHERE employee_id = ?").get(worker.id).n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worker_documents WHERE employee_id = ?").get(worker.id).n, 0);
    assert.equal(fs.existsSync(path.join(uploadDir, "11111111-1111-4111-8111-111111111111.pdf")), false);

    const log = auditBlob(db);
    for (const secret of [
      "ZZ TEST Former",
      "ZZ TEST Metal",
      "214-555-0177",
      "ciphertext-ssn-zztest-former",
      "ciphertext-routing-zztest",
      "32.7767",
      "ZZ TEST Open Sig",
      "ZZ TEST private note",
      "ZZ-TEST-AGENT",
      "zz-test-session-hash",
      "zz-test-link-hash",
      "zz-test-credential",
      "zz-test-challenge",
      "ZZ TEST Phone",
      "ZZ TEST License.pdf",
      "11111111-1111-4111-8111-111111111111.pdf",
      "zztest.former",
    ]) {
      assert.equal(log.includes(secret), false, secret);
    }
    assert.match(log, /full_name/);
    assert.match(log, /ssn_ciphertext/);
    assert.match(log, new RegExp(packetId));
    assert.match(log, new RegExp(worker.id));

    const again = await request(base, "/api/admin/retention", { token });
    assert.equal(again.data.records.some((record) => record.id === recordId), false);
    assert.equal(admin.id.length > 0, true);
  } finally {
    await harness.close();
  }
});

test("an unconfirmed direct call does not delete, and a confirmed call can target one record", () => {
  const db = openDatabase(":memory:");
  const actor = { name: "Office Admin", username: "zztest.admin" };
  const keepId = crypto.randomUUID();
  const dropId = crypto.randomUUID();
  insertApplication(db, {
    id: keepId,
    createdAt: "2017-01-01T00:00:00.000Z",
    fullName: "ZZ TEST Keep",
    phone: "214-555-0160",
    email: "zztest.keep@example.com",
    history: "[]",
  });
  insertApplication(db, {
    id: dropId,
    createdAt: "2017-02-01T00:00:00.000Z",
    fullName: "ZZ TEST Drop",
    phone: "214-555-0161",
    email: "zztest.drop@example.com",
    history: "[]",
  });
  assert.throws(
    () => deleteExpiredRecords(db, actor, { recordId: `application:${dropId}` }, NOW),
    /Confirm the deletion/,
  );
  assert.equal(db.prepare("SELECT full_name FROM applications WHERE id = ?").get(dropId).full_name, "ZZ TEST Drop");
  const result = deleteExpiredRecords(db, actor, { confirm: true, recordId: `application:${dropId}` }, NOW);
  assert.equal(result.deleted, 1);
  assert.equal(db.prepare("SELECT full_name FROM applications WHERE id = ?").get(dropId).full_name, "Removed applicant");
  assert.equal(db.prepare("SELECT full_name, phone FROM applications WHERE id = ?").get(keepId).full_name, "ZZ TEST Keep");
  assert.equal(db.prepare("SELECT phone FROM applications WHERE id = ?").get(keepId).phone, "214-555-0160");
  db.close();
});
