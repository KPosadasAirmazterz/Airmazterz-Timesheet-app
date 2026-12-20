process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { decryptString } from "../server/field-crypto.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SIGNATURE_PNG = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

function signup(overrides = {}) {
  return {
    draftId: crypto.randomUUID(),
    firstName: "Casey",
    lastName: "Nguyen",
    phone: "214-555-0148",
    last4: "6789",
    username: "casey.nguyen",
    pin: "135792",
    confirmPin: "135792",
    ...overrides,
  };
}

function packet(overrides = {}) {
  return {
    firstName: "Casey",
    middleInitial: "",
    lastName: "Nguyen",
    otherLastNames: "",
    address1: "123 Fake Street",
    address2: "",
    city: "Dallas",
    state: "TX",
    zip: "75201",
    ssn: "123-45-6789",
    w9: {
      businessName: "",
      taxClass: "individual",
      certified: true,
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
    directDeposit: { payMethod: "check_pickup" },
    emergency: { name: "Pat Example", relationship: "Sibling", phone: "214-555-0198" },
    acknowledgements: { atWill: true, truthful: true },
    signaturePng: SIGNATURE_PNG,
    ...overrides,
  };
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-existing-"));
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
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { text };
    }
  }
  return { response, data, text };
}

function hireToken(url) {
  return new URL(url).pathname.split("/").pop();
}

test("an existing employee stays pending until an admin approves the login they chose", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "office.admin", name: "Office Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "other.admin", name: "Other Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "crew.person", name: "Crew Person", pin: "246810" });
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.10",
      body: signup(),
    });
    assert.equal(created.response.status, 201, created.data.error);
    assert.equal(created.data.pin, undefined);
    assert.equal(created.data.last4, undefined);
    assert.equal(JSON.stringify(created.data).includes("6789"), false);
    assert.equal(JSON.stringify(created.data).includes("135792"), false);
    const row = harness.db.prepare("SELECT * FROM employees WHERE username = ?").get("casey.nguyen");
    assert.equal(row.pending_approval, 1);
    assert.equal(row.active, 0);
    assert.equal(row.company_id, null);
    assert.equal(decryptString(row.ssn_last4_ciphertext), "6789");
    assert.equal(row.ssn_last4_ciphertext.includes("6789"), false);
    assert.equal(decryptString(row.pin_ciphertext), "135792");
    assert.equal(await bcrypt.compare("135792", row.password_hash), true);

    const early = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.11",
      body: { username: "casey.nguyen", pin: "135792" },
    });
    assert.equal(early.response.status, 403);
    assert.equal(early.data.pending, true);
    assert.equal(early.data.error, "Your account is waiting for office approval.");
    assert.equal(early.data.token, undefined);

    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.12",
      body: packet(),
    });
    assert.equal(finished.response.status, 201, finished.data.error);
    assert.equal(finished.data.existingEmployee, true);
    const listed = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.13",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const other = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.14",
      body: { username: "other.admin", pin: "correct-horse" },
    });
    const crew = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.15",
      body: { username: "crew.person", pin: "246810" },
    });
    const officeBox = await request(harness.base, "/api/admin/mailbox", { token: listed.data.token });
    const otherBox = await request(harness.base, "/api/admin/mailbox", { token: other.data.token });
    const notice = officeBox.data.items.find((item) => item.kind === "signup");
    assert.ok(notice);
    assert.equal(notice.name, "Casey Nguyen");
    assert.equal(notice.username, "casey.nguyen");
    assert.equal(notice.phone, "(214) 555-0148");
    assert.equal(JSON.stringify(officeBox.data).includes("6789"), false);
    assert.equal(JSON.stringify(officeBox.data).includes("135792"), false);
    assert.equal(otherBox.data.items.some((item) => item.id === notice.id), true);

    const people = await request(harness.base, "/api/admin/applicants", { token: listed.data.token });
    const person = people.data.applicants.find((item) => item.fullName === "Casey Nguyen");
    assert.equal(person.source, "existing");
    const detail = await request(harness.base, `/api/admin/applicants/${person.id}`, { token: listed.data.token });
    assert.equal(detail.data.source, "existing");
    assert.equal(detail.data.username, "casey.nguyen");
    assert.equal(detail.data.hasLast4, true);

    const anon = await request(harness.base, `/api/admin/applicants/${person.id}/approve`, { method: "POST", body: {} });
    assert.equal(anon.response.status, 401);
    const crewApprove = await request(harness.base, `/api/admin/applicants/${person.id}/approve`, {
      method: "POST",
      token: crew.data.token,
      body: {},
    });
    assert.equal(crewApprove.response.status, 403);
    const crewReveal = await request(harness.base, `/api/admin/employees/${row.id}/ssn-last4/reveal`, {
      method: "POST",
      token: crew.data.token,
      body: {},
    });
    assert.equal(crewReveal.response.status, 403);
    const revealed = await request(harness.base, `/api/admin/employees/${row.id}/ssn-last4/reveal`, {
      method: "POST",
      token: listed.data.token,
      body: {},
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.last4, "6789");
    const audit = harness.db
      .prepare("SELECT after_json FROM admin_audit WHERE action = 'ssn.reveal' AND target_id = ?")
      .get(row.id);
    assert.equal(audit.after_json.includes("6789"), false);

    const approved = await request(harness.base, `/api/admin/applicants/${person.id}/approve`, {
      method: "POST",
      token: listed.data.token,
      body: {},
    });
    assert.equal(approved.response.status, 201, approved.data.error);
    assert.equal(approved.data.worker.keptLogin, true);
    assert.equal(approved.data.worker.username, "casey.nguyen");
    assert.equal(approved.data.worker.pin, undefined);
    assert.equal(approved.data.worker.companyId, null);
    assert.equal(approved.data.worker.projectId, null);
    const after = harness.db.prepare("SELECT * FROM employees WHERE id = ?").get(row.id);
    assert.equal(after.active, 1);
    assert.equal(after.pending_approval, 0);
    assert.equal(after.company_id, null);
    assert.equal(after.assigned_project_id, null);
    assert.equal(decryptString(after.pin_ciphertext), "135792");
    assert.equal(await bcrypt.compare("135792", after.password_hash), true);

    const roster = await request(harness.base, "/api/admin/roster", { token: listed.data.token });
    const worker = roster.data.workers.find((item) => item.username === "casey.nguyen");
    assert.ok(worker);
    assert.equal(worker.companyName, null);
    assert.equal(worker.active, true);
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.16",
      body: { username: "casey.nguyen", pin: "135792" },
    });
    assert.equal(login.response.status, 200);
    assert.equal(login.data.employee.username, "casey.nguyen");
  } finally {
    await harness.close();
  }
});

test("a duplicate username is rejected in plain language", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "casey.nguyen", name: "Casey Nguyen", pin: "135792" });
    const taken = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.20",
      body: signup({ username: "Casey.Nguyen" }),
    });
    assert.equal(taken.response.status, 409);
    assert.equal(taken.data.error, "Username is taken, try another.");
    assert.equal(taken.data.error.includes("6789"), false);
  } finally {
    await harness.close();
  }
});

test("signing in before approval does not open the timesheet", async () => {
  const harness = await start();
  try {
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.30",
      body: signup({ username: "wait.worker", phone: "" }),
    });
    assert.equal(created.response.status, 201, created.data.error);
    const wrong = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.31",
      body: { username: "wait.worker", pin: "111111" },
    });
    assert.equal(wrong.response.status, 401);
    assert.equal(wrong.data.pending, undefined);
    const waiting = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.32",
      body: { username: "wait.worker", pin: "135792" },
    });
    assert.equal(waiting.response.status, 403);
    assert.equal(waiting.data.error, "Your account is waiting for office approval.");
    assert.equal(waiting.data.token, undefined);
  } finally {
    await harness.close();
  }
});

test("an existing employee can sign up with last 4 left blank and still get approved", async () => {
  const harness = await start();
  try {
    const applyPage = await request(harness.base, "/apply");
    assert.match(applyPage.text, />Last 4 of SSN</);
    assert.doesNotMatch(applyPage.text, /Last 4 of SSN \(optional\)/);
    assert.doesNotMatch(applyPage.text, /id="existing-last4"[^>]*required/);
    await createEmployee(harness.db, { username: "office.admin", name: "Office Admin", pin: "correct-horse", role: "admin" });
    const omitted = signup({ username: "blank.last4", firstName: "Riley", lastName: "Blank" });
    delete omitted.last4;
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.41",
      body: omitted,
    });
    assert.equal(created.response.status, 201, created.data.error);
    assert.equal(created.data.last4, undefined);

    const blank = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.42",
      body: signup({ last4: "   ", username: "spaces.last4", firstName: "Sam", lastName: "Space" }),
    });
    assert.equal(blank.response.status, 201, blank.data.error);

    const row = harness.db.prepare("SELECT * FROM employees WHERE username = ?").get("blank.last4");
    assert.equal(row.ssn_last4_ciphertext, null);
    assert.equal(row.pending_approval, 1);
    assert.equal(row.active, 0);

    const waiting = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.43",
      body: { username: "blank.last4", pin: "135792" },
    });
    assert.equal(waiting.response.status, 403);
    assert.equal(waiting.data.error, "Your account is waiting for office approval.");

    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.44",
      body: packet({ firstName: "Riley", lastName: "Blank" }),
    });
    assert.equal(finished.response.status, 201, finished.data.error);

    const admin = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.45",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const people = await request(harness.base, "/api/admin/applicants", { token: admin.data.token });
    const person = people.data.applicants.find((item) => item.username === "blank.last4" || item.fullName === "Riley Blank");
    assert.ok(person);
    const detail = await request(harness.base, `/api/admin/applicants/${person.id}`, { token: admin.data.token });
    assert.equal(detail.data.source, "existing");
    assert.equal(detail.data.username, "blank.last4");
    assert.equal(detail.data.hasLast4, false);
    assert.equal(detail.data.last4, undefined);

    const revealed = await request(harness.base, `/api/admin/employees/${row.id}/ssn-last4/reveal`, {
      method: "POST",
      token: admin.data.token,
      body: {},
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.viewable, false);
    assert.equal(revealed.data.message, "No last 4 is on file.");
    assert.equal(revealed.data.last4, undefined);

    const approved = await request(harness.base, `/api/admin/applicants/${person.id}/approve`, {
      method: "POST",
      token: admin.data.token,
      body: {},
    });
    assert.equal(approved.response.status, 201, approved.data.error);
    assert.equal(approved.data.worker.keptLogin, true);
    assert.equal(approved.data.worker.username, "blank.last4");

    const after = harness.db.prepare("SELECT * FROM employees WHERE id = ?").get(row.id);
    assert.equal(after.active, 1);
    assert.equal(after.pending_approval, 0);
    assert.equal(after.ssn_last4_ciphertext, null);

    const roster = await request(harness.base, "/api/admin/roster", { token: admin.data.token });
    const worker = roster.data.workers.find((item) => item.username === "blank.last4");
    assert.ok(worker);
    assert.equal(worker.hasLast4, false);
    assert.equal(worker.last4, undefined);

    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.46",
      body: { username: "blank.last4", pin: "135792" },
    });
    assert.equal(login.response.status, 200);
    assert.equal(login.data.employee.username, "blank.last4");
    assert.equal(login.data.employee.last4, undefined);
  } finally {
    await harness.close();
  }
});

test("a blank SSN, ITIN, or EIN does not block the packet or the standalone W-9", async () => {
  const harness = await start();
  try {
    const hirePage = await request(harness.base, `/hire/${"c".repeat(43)}`);
    assert.match(hirePage.text, />SSN, ITIN, or EIN</);
    assert.doesNotMatch(hirePage.text, /ITIN, or EIN \(optional\)/);
    assert.doesNotMatch(hirePage.text, /You can leave this blank and continue/);
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.47",
      body: signup({ last4: "", username: "blank.tin", firstName: "Riley", lastName: "Blank" }),
    });
    assert.equal(created.response.status, 201, created.data.error);
    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.48",
      body: packet({ firstName: "Riley", lastName: "Blank", ssn: "" }),
    });
    assert.equal(finished.response.status, 201, finished.data.error);
    const row = harness.db.prepare("SELECT id FROM employees WHERE username = ?").get("blank.tin");
    const packetRow = harness.db.prepare("SELECT ssn_ciphertext FROM new_hire_packets").get();
    assert.equal(packetRow.ssn_ciphertext, null);
    const stored = harness.db.prepare("SELECT tin_ciphertext FROM contractor_w9 WHERE employee_id = ?").get(row.id);
    assert.equal(stored.tin_ciphertext, null);

    harness.db.prepare("DELETE FROM contractor_w9 WHERE employee_id = ?").run(row.id);
    const saved = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken, { tin: "" }),
    });
    assert.equal(saved.response.status, 201, saved.data.error);
    const standalone = harness.db.prepare("SELECT tin_ciphertext FROM contractor_w9 WHERE employee_id = ?").get(row.id);
    assert.equal(standalone.tin_ciphertext, null);
    const badTin = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken, { tin: "12" }),
    });
    assert.equal(badTin.response.status, 409);
  } finally {
    await harness.close();
  }
});

test("a bad last 4 is rejected and never stored", async () => {
  const harness = await start();
  try {
    for (const [index, last4] of ["123", "12345", "12a4", "12 4"].entries()) {
      const result = await request(harness.base, "/api/existing-employee", {
        method: "POST",
        ip: `203.0.113.${40 + index}`,
        body: signup({ last4, username: `bad.${last4.length}.${last4.replace(/\W/g, "x")}` }),
      });
      assert.equal(result.response.status, 400, last4);
      assert.equal(result.data.error, "Last 4 must be 4 numbers.");
    }
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM employees").get().n, 0);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM applications").get().n, 0);
  } finally {
    await harness.close();
  }
});

test("too many signup attempts lock the address the same way login does", async () => {
  const harness = await start();
  try {
    let last;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      last = await request(harness.base, "/api/existing-employee", {
        method: "POST",
        ip: "203.0.113.80",
        body: signup({ last4: "12", username: "rate.user" }),
      });
    }
    assert.equal(last.response.status, 429);
    assert.match(last.data.error, /Too many attempts/);
    assert.equal(last.data.error.includes("12"), false);
  } finally {
    await harness.close();
  }
});

function w9(token, overrides = {}) {
  return {
    token,
    legalName: "Casey Nguyen",
    businessName: "",
    taxClass: "individual",
    address1: "123 Fake Street",
    address2: "",
    city: "Dallas",
    state: "TX",
    zip: "75201",
    tin: "123456789",
    certified: true,
    signaturePng: SIGNATURE_PNG,
    ...overrides,
  };
}

test("an existing employee W-9 is encrypted and only an admin can open the TIN", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "office.admin", name: "Office Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "crew.person", name: "Crew Person", pin: "246810" });
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.90",
      body: signup({ username: "w9.worker" }),
    });
    assert.equal(created.response.status, 201, created.data.error);
    const early = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken),
    });
    assert.equal(early.response.status, 409);
    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.91",
      body: packet(),
    });
    assert.equal(finished.response.status, 201, finished.data.error);
    assert.equal(finished.data.w9.legalName, "Casey Nguyen");
    assert.equal(finished.data.w9.city, "Dallas");
    assert.equal(finished.data.w9Complete, true);
    const badTin = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken, { tin: "1234" }),
    });
    assert.equal(badTin.response.status, 409);
    assert.equal(badTin.data.error, "This 1099 form was already sent.");
    assert.equal(JSON.stringify(badTin.data).includes("1234"), false);
    const saved = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken, { tin: "123-45-6789" }),
    });
    assert.equal(saved.response.status, 409);
    assert.equal(JSON.stringify(saved.data).includes("123456789"), false);
    assert.equal(JSON.stringify(saved.data).includes("6789"), false);
    const row = harness.db.prepare("SELECT id FROM employees WHERE username = ?").get("w9.worker");
    const stored = harness.db.prepare("SELECT * FROM contractor_w9 WHERE employee_id = ?").get(row.id);
    assert.equal(stored.legal_name, "Casey Nguyen");
    assert.equal(stored.tax_class, "individual");
    assert.equal(stored.certified, 1);
    assert.equal(stored.tin_ciphertext.includes("123456789"), false);
    assert.equal(decryptString(stored.tin_ciphertext), "123456789");
    const status = await request(harness.base, `/api/existing-employee/status?token=${encodeURIComponent(created.data.statusToken)}`);
    assert.equal(status.data.state, "pending");
    assert.equal(status.data.w9Complete, true);
    assert.equal(JSON.stringify(status.data).includes("123456789"), false);

    const admin = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.92",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const crew = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.93",
      body: { username: "crew.person", pin: "246810" },
    });
    const people = await request(harness.base, "/api/admin/applicants", { token: admin.data.token });
    const person = people.data.applicants.find((item) => item.fullName === "Casey Nguyen");
    const detail = await request(harness.base, `/api/admin/applicants/${person.id}`, { token: admin.data.token });
    assert.equal(detail.data.w9.legalName, "Casey Nguyen");
    assert.equal(detail.data.w9.tinHidden, true);
    assert.equal(detail.data.w9.tin, undefined);
    assert.equal(JSON.stringify(detail.data).includes("123456789"), false);
    const anon = await request(harness.base, `/api/admin/employees/${row.id}/w9-tin/reveal`, { method: "POST", body: {} });
    assert.equal(anon.response.status, 401);
    const crewReveal = await request(harness.base, `/api/admin/employees/${row.id}/w9-tin/reveal`, {
      method: "POST",
      token: crew.data.token,
      body: {},
    });
    assert.equal(crewReveal.response.status, 403);
    const revealed = await request(harness.base, `/api/admin/employees/${row.id}/w9-tin/reveal`, {
      method: "POST",
      token: admin.data.token,
      body: {},
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.tin, "123-45-6789");
    const audit = harness.db
      .prepare("SELECT after_json FROM admin_audit WHERE action = 'w9.reveal' AND target_id = ?")
      .get(row.id);
    assert.equal(audit.after_json.includes("123456789"), false);
    assert.equal(audit.after_json.includes("6789"), false);

    const blocked = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.94",
      body: { username: "w9.worker", pin: "135792" },
    });
    assert.equal(blocked.response.status, 403);
    assert.equal(blocked.data.error, "Your account is waiting for office approval.");

    const approved = await request(harness.base, `/api/admin/applicants/${person.id}/approve`, {
      method: "POST",
      token: admin.data.token,
      body: {},
    });
    assert.equal(approved.response.status, 201, approved.data.error);
    assert.equal(approved.data.worker.keptLogin, true);
    assert.equal(approved.data.worker.pin, undefined);
    const profile = await request(harness.base, `/api/admin/employees/${row.id}`, { token: admin.data.token });
    assert.equal(profile.data.w9.legalName, "Casey Nguyen");
    assert.equal(profile.data.w9.tin, undefined);
    assert.equal(JSON.stringify(profile.data).includes("123456789"), false);
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.95",
      body: { username: "w9.worker", pin: "135792" },
    });
    assert.equal(login.response.status, 200);
    assert.equal(login.data.employee.username, "w9.worker");
  } finally {
    await harness.close();
  }
});

test("signup and the W-9 notify admins, and the pending count drops after approval", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "office.admin", name: "Office Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "other.admin", name: "Other Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "crew.person", name: "Crew Person", pin: "246810" });
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.70",
      body: signup({ username: "notice.worker" }),
    });
    assert.equal(created.response.status, 201, created.data.error);

    const admin = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.71",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const other = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.72",
      body: { username: "other.admin", pin: "correct-horse" },
    });
    const crew = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.73",
      body: { username: "crew.person", pin: "246810" },
    });

    const anonCount = await request(harness.base, "/api/admin/pending-approvals");
    assert.equal(anonCount.response.status, 401);
    const crewCount = await request(harness.base, "/api/admin/pending-approvals", { token: crew.data.token });
    assert.equal(crewCount.response.status, 403);

    const officeBox = await request(harness.base, "/api/admin/mailbox", { token: admin.data.token });
    const otherBox = await request(harness.base, "/api/admin/mailbox", { token: other.data.token });
    const signupNotice = officeBox.data.items.find((item) => item.kind === "signup" && item.stage === "signup");
    assert.ok(signupNotice);
    assert.equal(signupNotice.name, "Casey Nguyen");
    assert.equal(signupNotice.username, "notice.worker");
    assert.equal(signupNotice.status, "open");
    assert.ok(signupNotice.applicationId);
    assert.equal(otherBox.data.items.some((item) => item.id === signupNotice.id), true);
    assert.equal(JSON.stringify(officeBox.data).includes("6789"), false);
    assert.equal(JSON.stringify(officeBox.data).includes("135792"), false);

    const before = await request(harness.base, "/api/admin/pending-approvals", { token: admin.data.token });
    assert.equal(before.response.status, 200);
    assert.equal(before.data.count, 1);
    assert.equal(before.data.applicants[0].username, "notice.worker");
    assert.equal(before.data.applicants[0].applicationId, signupNotice.applicationId);

    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.74",
      body: packet(),
    });
    assert.equal(finished.response.status, 201, finished.data.error);
    const saved = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken),
    });
    assert.equal(saved.response.status, 409);
    const afterW9 = await request(harness.base, "/api/admin/mailbox", { token: admin.data.token });
    const w9Notice = afterW9.data.items.find((item) => item.kind === "signup" && item.stage === "w9");
    assert.ok(w9Notice);
    assert.equal(w9Notice.name, "Casey Nguyen");
    assert.equal(w9Notice.username, "notice.worker");
    assert.equal(JSON.stringify(afterW9.data).includes("123456789"), false);

    const approved = await request(harness.base, `/api/admin/applicants/${signupNotice.applicationId}/approve`, {
      method: "POST",
      token: admin.data.token,
      body: {},
    });
    assert.equal(approved.response.status, 201, approved.data.error);
    const after = await request(harness.base, "/api/admin/pending-approvals", { token: admin.data.token });
    assert.equal(after.data.count, 0);
    assert.deepEqual(after.data.applicants, []);
    const closed = await request(harness.base, "/api/admin/mailbox", { token: other.data.token });
    assert.equal(closed.data.items.filter((item) => item.kind === "signup").every((item) => item.status === "handled"), true);
  } finally {
    await harness.close();
  }
});

test("only an admin can approve an existing employee or reveal the last 4", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "office.admin", name: "Office Admin", pin: "correct-horse", role: "admin" });
    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.50",
      body: signup({ username: "ana.rivera", firstName: "Ana", lastName: "Rivera" }),
    });
    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.51",
      body: packet({ firstName: "Ana", lastName: "Rivera" }),
    });
    assert.equal(finished.response.status, 201, finished.data.error);
    const row = harness.db.prepare("SELECT id FROM employees WHERE username = ?").get("ana.rivera");
    const anonReveal = await request(harness.base, `/api/admin/employees/${row.id}/ssn-last4/reveal`, {
      method: "POST",
      body: {},
    });
    assert.equal(anonReveal.response.status, 401);
    const admin = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.52",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const people = await request(harness.base, "/api/admin/applicants", { token: admin.data.token });
    const person = people.data.applicants.find((item) => item.source === "existing");
    const approved = await request(harness.base, `/api/admin/applicants/${person.id}/approve`, {
      method: "POST",
      token: admin.data.token,
      body: {},
    });
    assert.equal(approved.response.status, 201, approved.data.error);
    assert.equal(approved.data.worker.keptLogin, true);
  } finally {
    await harness.close();
  }
});

test("an unchecked or omitted W-9 certification does not block the packet or the standalone W-9", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "office.admin", name: "Office Admin", pin: "correct-horse", role: "admin" });
    const admin = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.93",
      body: { username: "office.admin", pin: "correct-horse" },
    });

    const created = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.94",
      body: signup({ last4: "", username: "unchecked.w9", firstName: "Riley", lastName: "Blank" }),
    });
    assert.equal(created.response.status, 201, created.data.error);
    const finished = await request(harness.base, `/api/hire/${hireToken(created.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.95",
      body: packet({
        firstName: "Riley",
        lastName: "Blank",
        ssn: "",
        w9: { businessName: "", taxClass: "individual", certified: false },
      }),
    });
    assert.equal(finished.response.status, 201, finished.data.error);
    const row = harness.db.prepare("SELECT id FROM employees WHERE username = ?").get("unchecked.w9");
    const packetRow = harness.db.prepare("SELECT application_id, w9_certified, ssn_ciphertext FROM new_hire_packets").get();
    assert.equal(packetRow.w9_certified, 0);
    assert.equal(packetRow.ssn_ciphertext, null);
    const copied = harness.db.prepare("SELECT certified, tin_ciphertext FROM contractor_w9 WHERE employee_id = ?").get(row.id);
    assert.equal(copied.certified, 0);
    assert.equal(copied.tin_ciphertext, null);
    const viewed = await request(harness.base, `/api/admin/applicants/${packetRow.application_id}/packet`, { token: admin.data.token });
    assert.equal(viewed.response.status, 200);
    assert.equal(viewed.data.w9.certified, false);

    harness.db.prepare("DELETE FROM contractor_w9 WHERE employee_id = ?").run(row.id);
    const saved = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(created.data.statusToken, { tin: "", certified: false }),
    });
    assert.equal(saved.response.status, 201, saved.data.error);
    const standalone = harness.db.prepare("SELECT certified, tin_ciphertext FROM contractor_w9 WHERE employee_id = ?").get(row.id);
    assert.equal(standalone.certified, 0);
    assert.equal(standalone.tin_ciphertext, null);

    const omittedSignup = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.96",
      body: signup({ last4: "", username: "omitted.w9", firstName: "Omar", lastName: "Blank" }),
    });
    assert.equal(omittedSignup.response.status, 201, omittedSignup.data.error);
    const omittedPacket = packet({ firstName: "Omar", lastName: "Blank", ssn: "" });
    delete omittedPacket.w9.certified;
    const omittedFinished = await request(harness.base, `/api/hire/${hireToken(omittedSignup.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.97",
      body: omittedPacket,
    });
    assert.equal(omittedFinished.response.status, 201, omittedFinished.data.error);
    const omittedRow = harness.db.prepare("SELECT id FROM employees WHERE username = ?").get("omitted.w9");
    assert.equal(harness.db.prepare("SELECT w9_certified FROM new_hire_packets WHERE application_id = (SELECT application_id FROM contractor_w9 WHERE employee_id = ?)").get(omittedRow.id).w9_certified, 0);
    harness.db.prepare("DELETE FROM contractor_w9 WHERE employee_id = ?").run(omittedRow.id);
    const omittedBody = w9(omittedSignup.data.statusToken, { tin: "" });
    delete omittedBody.certified;
    const omittedSaved = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: omittedBody,
    });
    assert.equal(omittedSaved.response.status, 201, omittedSaved.data.error);
    assert.equal(harness.db.prepare("SELECT certified FROM contractor_w9 WHERE employee_id = ?").get(omittedRow.id).certified, 0);

    const checkedSignup = await request(harness.base, "/api/existing-employee", {
      method: "POST",
      ip: "203.0.113.98",
      body: signup({ username: "checked.w9" }),
    });
    assert.equal(checkedSignup.response.status, 201, checkedSignup.data.error);
    const checkedFinished = await request(harness.base, `/api/hire/${hireToken(checkedSignup.data.hireUrl)}`, {
      method: "POST",
      ip: "203.0.113.99",
      body: packet({ w9: { businessName: "", taxClass: "individual", certified: true } }),
    });
    assert.equal(checkedFinished.response.status, 201, checkedFinished.data.error);
    const checkedRow = harness.db.prepare("SELECT id FROM employees WHERE username = ?").get("checked.w9");
    assert.equal(harness.db.prepare("SELECT certified FROM contractor_w9 WHERE employee_id = ?").get(checkedRow.id).certified, 1);
    harness.db.prepare("DELETE FROM contractor_w9 WHERE employee_id = ?").run(checkedRow.id);
    const checkedSaved = await request(harness.base, "/api/existing-employee/w9", {
      method: "POST",
      body: w9(checkedSignup.data.statusToken, { certified: true }),
    });
    assert.equal(checkedSaved.response.status, 201, checkedSaved.data.error);
    assert.equal(harness.db.prepare("SELECT certified FROM contractor_w9 WHERE employee_id = ?").get(checkedRow.id).certified, 1);
  } finally {
    await harness.close();
  }
});
