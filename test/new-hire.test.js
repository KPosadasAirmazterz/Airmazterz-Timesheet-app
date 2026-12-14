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
import { decryptString, encryptString, maskSsn, maskTail, routingChecksumOk } from "../server/field-crypto.js";
import { hasSpanish } from "../public/packet-i18n.js";

const KEY = process.env.FIELD_ENCRYPTION_KEY;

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
    ssn: "123-45-6789",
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
      bankName: "Fake Bank",
      routingNumber: "111000025",
      accountNumber: "9876543210",
      accountType: "checking",
      acknowledged: true,
    },
    emergency: { name: "Pat Example", relationship: "Sibling", phone: "214-555-0198" },
    signature: "Mock Applicant",
    packetAcknowledged: true,
    ...overrides,
  };
}

function hireToken(url) {
  return new URL(url).pathname.split("/").pop();
}

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-hire-"));
  const dbPath = path.join(dir, "app.sqlite");
  const db = openDatabase(dbPath);
  const app = createApp(db, { trustProxy: true });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    dbPath,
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

test("encryption round trip hides the value and rejects a bad key or a tampered payload", () => {
  assert.equal(routingChecksumOk("111000025"), true);
  assert.equal(routingChecksumOk("000000000"), false);
  assert.equal(routingChecksumOk("123456789"), false);
  const secret = "123-45-6789";
  const stored = encryptString(secret);
  assert.equal(stored.includes(secret), false);
  assert.equal(stored.startsWith("v1:"), true);
  assert.equal(decryptString(stored), secret);
  assert.equal(maskSsn("123456789"), "***-**-6789");
  assert.equal(maskTail("9876543210").endsWith("3210"), true);
  assert.equal(maskTail("9876543210").includes("9876543210"), false);
  assert.equal(maskTail("9876"), "••••");

  const parts = stored.split(":");
  parts[3] = Buffer.from("nope").toString("base64");
  assert.throws(() => decryptString(parts.join(":")), /could not be opened/i);

  process.env.FIELD_ENCRYPTION_KEY = "ef".repeat(32);
  try {
    assert.throws(() => decryptString(stored), /could not be opened/i);
  } finally {
    process.env.FIELD_ENCRYPTION_KEY = KEY;
  }
});

test("a packet needs a live link, stores ciphertext, and stays admin-only", async () => {
  const harness = await start();
  const { db, base, dbPath } = harness;
  try {
    const appColumns = db.prepare("PRAGMA table_info(applications)").all().map((column) => column.name);
    assert.equal(appColumns.includes("ssn"), false);
    assert.doesNotMatch(appColumns.join(","), /ssn|bank|routing|account_number/i);
    const columns = db.prepare("PRAGMA table_info(new_hire_packets)").all().map((column) => column.name);
    assert.equal(columns.includes("ssn"), false);
    assert.equal(columns.includes("account_number"), false);
    assert.ok(columns.includes("ssn_ciphertext"));

    const sneaky = await request(base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.11",
      body: application({ ssn: "123-45-6789", routingNumber: "111000025", accountNumber: "9876543210" }),
    });
    assert.equal(sneaky.response.status, 400);
    assert.equal(JSON.stringify(sneaky.data).includes("123-45-6789"), false);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM applications").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);

    const noEmergency = application();
    noEmergency.emergency.name = "";
    const emergency = await request(base, "/api/apply", { method: "POST", ip: "203.0.113.14", body: noEmergency });
    assert.equal(emergency.response.status, 400);
    assert.match(emergency.data.error, /Emergency contact name/);

    const blocked = await request(base, `/api/hire/${"a".repeat(43)}`);
    assert.equal(blocked.response.status, 404);
    assert.match(blocked.data.error, /not valid/);
    const hirePage = await request(base, `/hire/${"b".repeat(43)}`);
    assert.equal(hirePage.response.status, 200);
    assert.match(hirePage.text, /name="ssn"/);
    assert.match(hirePage.text, /Section 2/);
    assert.doesNotMatch(hirePage.text, /123-45-6789/);

    const submitted = await request(base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.17",
      body: application(),
    });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    assert.equal(submitted.data.signedAt, undefined);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);
    assert.equal(fs.readFileSync(dbPath).includes(Buffer.from("123456789")), false);

    await createEmployee(db, { username: "hire.admin", name: "Hire Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(db, { username: "hire.crew", name: "Hire Crew", pin: "246810" });
    await createEmployee(db, { username: "hire.worker", name: "Hire Worker", pin: "135790" });
    const workerId = db.prepare("SELECT id FROM employees WHERE username = ?").get("hire.worker").id;
    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.30",
      body: { username: "hire.crew", pin: "246810" },
    });
    const crewLink = await request(base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: crewLogin.data.token,
      body: {},
    });
    assert.equal(crewLink.response.status, 403);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      ip: "203.0.113.31",
      body: { username: "hire.admin", pin: "correct-horse" },
    });
    const token = adminLogin.data.token;
    const anonLink = await request(base, `/api/admin/applicants/${submitted.data.id}/hire-link`, { method: "POST", body: {} });
    assert.equal(anonLink.response.status, 401);

    const sent = await request(base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token,
      body: {},
    });
    assert.equal(sent.response.status, 201, sent.data?.error || sent.text);
    assert.match(sent.data.url, /\/hire\//);
    assert.match(sent.data.expiresCentral, /CT$/);
    const linkToken = hireToken(sent.data.url);
    const opened = await request(base, `/api/hire/${linkToken}`);
    assert.equal(opened.response.status, 200);
    assert.equal(opened.data.fullName, "Mock Applicant");
    assert.equal(opened.data.address1, "123 Fake Street");
    assert.equal(opened.data.ssn, undefined);
    assert.equal(JSON.stringify(opened.data).includes("routing"), false);

    db.prepare("UPDATE new_hire_links SET expires_at = ?").run("2000-01-01T00:00:00.000Z");
    const expired = await request(base, `/api/hire/${linkToken}`);
    assert.equal(expired.response.status, 410);
    assert.match(expired.data.error, /expired/i);
    const fresh = await request(base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token,
      body: {},
    });
    assert.equal(fresh.response.status, 201);
    const live = hireToken(fresh.data.url);
    const oldLink = await request(base, `/api/hire/${linkToken}`);
    assert.equal(oldLink.response.status, 404);

    const noSignature = packet();
    delete noSignature.signature;
    const missingSignature = await request(base, `/api/hire/${live}`, { method: "POST", body: noSignature });
    assert.equal(missingSignature.response.status, 400);
    assert.match(missingSignature.data.error, /Signature is required/);

    const badSsn = await request(base, `/api/hire/${live}`, { method: "POST", body: packet({ ssn: "000-00-0000" }) });
    assert.equal(badSsn.response.status, 400);
    assert.match(badSsn.data.error, /Social Security number/);
    assert.equal(JSON.stringify(badSsn.data).includes("000-00-0000"), false);

    const noFiling = packet();
    noFiling.w4.filingStatus = "";
    const filing = await request(base, `/api/hire/${live}`, { method: "POST", body: noFiling });
    assert.equal(filing.response.status, 400);
    assert.match(filing.data.error, /filing status/i);

    const exemptBody = packet();
    exemptBody.w4 = { ...exemptBody.w4, exempt: true, filingStatus: "single", qualifyingChildren: 1 };
    const exempted = await request(base, `/api/hire/${live}`, { method: "POST", body: exemptBody });
    assert.equal(exempted.response.status, 400);
    assert.match(exempted.data.error, /Steps 2, 3, and 4/);

    const noType = packet();
    noType.directDeposit.accountType = "money-market";
    const accountType = await request(base, `/api/hire/${live}`, { method: "POST", body: noType });
    assert.equal(accountType.response.status, 400);
    assert.match(accountType.data.error, /checking or savings/);

    const resident = packet();
    resident.i9 = { ...resident.i9, citizenship: "permanent_resident", document: "none" };
    const i9 = await request(base, `/api/hire/${live}`, { method: "POST", body: resident });
    assert.equal(i9.response.status, 400);
    assert.match(i9.data.error, /A-Number/);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);
    assert.equal(db.prepare("SELECT used_at FROM new_hire_links WHERE token_hash = ?").get(
      crypto.createHash("sha256").update(live).digest("hex"),
    ).used_at, null);

    const hired = await request(base, `/api/hire/${live}`, { method: "POST", body: packet() });
    assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
    assert.match(hired.data.signedCentral, /CT$/);
    assert.equal(JSON.stringify(hired.data).includes("123-45-6789"), false);
    const again = await request(base, `/api/hire/${live}`, { method: "POST", body: packet() });
    assert.equal(again.response.status, 410);
    assert.match(again.data.error, /already sent/i);
    const reopen = await request(base, `/api/hire/${live}`);
    assert.equal(reopen.response.status, 410);

    const raw = fs.readFileSync(dbPath);
    assert.equal(raw.includes(Buffer.from("123456789")), false);
    assert.equal(raw.includes(Buffer.from("123-45-6789")), false);
    assert.equal(raw.includes(Buffer.from("9876543210")), false);
    assert.equal(raw.includes(Buffer.from("111000025")), false);

    const row = db.prepare("SELECT * FROM new_hire_packets").get();
    assert.equal(decryptString(row.ssn_ciphertext), "123456789");
    assert.equal(decryptString(row.account_ciphertext), "9876543210");
    assert.equal(decryptString(row.routing_ciphertext), "111000025");
    assert.equal(row.ack_version, "placeholder-1");
    assert.equal(row.w4_revision, "2026");
    assert.equal(row.step3_total_cents, 0);
    assert.notEqual(row.signed_at, "");

    const anon = await request(base, `/api/admin/applicants/${submitted.data.id}/packet`);
    assert.equal(anon.response.status, 401);
    assert.equal(JSON.stringify(anon.data).includes("123456789"), false);

    const crew = await request(base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: crewLogin.data.token });
    assert.equal(crew.response.status, 403);
    assert.equal(crew.data.error, "Administrator login required.");
    const crewReveal = await request(base, `/api/admin/applicants/${submitted.data.id}/packet/reveal`, {
      method: "POST",
      token: crewLogin.data.token,
      body: { field: "ssn" },
    });
    assert.equal(crewReveal.response.status, 403);
    assert.equal(JSON.stringify(crewReveal.data).includes("123-45-6789"), false);
    const crewWorker = await request(base, `/api/admin/workers/${workerId}/packet`, { token: crewLogin.data.token });
    assert.equal(crewWorker.response.status, 403);

    const viewed = await request(base, `/api/admin/applicants/${submitted.data.id}/packet`, { token });
    assert.equal(viewed.response.status, 200);
    assert.equal(viewed.data.w4.ssnMasked, "***-**-6789");
    assert.equal(viewed.data.directDeposit.accountMasked.endsWith("3210"), true);
    assert.equal(JSON.stringify(viewed.data).includes("123-45-6789"), false);
    assert.equal(JSON.stringify(viewed.data).includes("123456789"), false);
    assert.equal(JSON.stringify(viewed.data).includes("9876543210"), false);
    assert.equal(viewed.data.section2Collected, false);
    assert.equal(viewed.data.texasStateWithholding, false);
    assert.equal(viewed.data.acknowledgements.version, "placeholder-1");

    const revealed = await request(base, `/api/admin/applicants/${submitted.data.id}/packet/reveal`, {
      method: "POST",
      token,
      body: { field: "ssn" },
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.value, "123-45-6789");

    const audits = db.prepare("SELECT action, after_json FROM admin_audit WHERE action LIKE 'new_hire.%'").all();
    const actions = audits.map((entry) => entry.action);
    assert.ok(actions.includes("new_hire.view"));
    assert.ok(actions.includes("new_hire.reveal"));
    assert.ok(actions.includes("new_hire.send"));
    assert.equal(JSON.stringify(audits).includes(live), false);
    assert.equal(JSON.stringify(audits).includes("123-45-6789"), false);
    assert.equal(JSON.stringify(audits).includes("123456789"), false);
    assert.equal(JSON.stringify(audits).includes("9876543210"), false);
    assert.match(audits.find((entry) => entry.action === "new_hire.reveal").after_json, /Social Security number/);

    const attached = await request(base, `/api/admin/applicants/${submitted.data.id}/packet/worker`, {
      method: "POST",
      token,
      body: { employeeId: workerId },
    });
    assert.equal(attached.response.status, 200);
    assert.equal(attached.data.employeeName, "Hire Worker");
    const workerPacket = await request(base, `/api/admin/workers/${workerId}/packet`, { token });
    assert.equal(workerPacket.response.status, 200);
    assert.equal(workerPacket.data.worker.name, "Hire Worker");
    assert.equal(workerPacket.data.packet.w4.ssnMasked, "***-**-6789");
    assert.equal(JSON.stringify(workerPacket.data).includes("123456789"), false);

    const shell = await request(base, `/admin/workers/${workerId}`);
    assert.equal(shell.response.status, 200);
    assert.match(shell.text, /workers\.js/);
    assert.doesNotMatch(shell.text, /123-45-6789/);
  } finally {
    await harness.close();
  }
});

test("new-hire paperwork is refused when the encryption key is missing", async () => {
  const harness = await start();
  try {
    const submitted = await request(harness.base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.50",
      body: application(),
    });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "key.admin", name: "Key Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.51",
      body: { username: "key.admin", pin: "correct-horse" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    assert.equal(sent.response.status, 201, sent.data?.error || sent.text);
    const previous = process.env.FIELD_ENCRYPTION_KEY;
    delete process.env.FIELD_ENCRYPTION_KEY;
    try {
      const refused = await request(harness.base, `/api/hire/${hireToken(sent.data.url)}`, {
        method: "POST",
        body: packet(),
      });
      assert.equal(refused.response.status, 503);
      assert.match(refused.data.error, /call the office/i);
      assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);
    } finally {
      process.env.FIELD_ENCRYPTION_KEY = previous;
    }
  } finally {
    await harness.close();
  }
});

test("apply and admin packet screens have Spanish for every visible string", () => {
  const files = ["apply.html", "apply.js", "hire.html", "hire.js", "applicants.html", "applicants.js", "workers.html", "workers.js", "packet-view.js"];
  const keys = new Set();
  for (const name of files) {
    const text = fs.readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
    for (const match of text.matchAll(/data-i18n(?:-placeholder|-aria)?="([^"]*)"/g)) keys.add(match[1]);
    for (const match of text.matchAll(/data-title="([^"]*)"/g)) keys.add(match[1]);
    for (const match of text.matchAll(/\bt\(\s*"((?:\\.|[^"\\])*)"/g)) keys.add(match[1]);
    for (const match of text.matchAll(/\bterm\(\s*"((?:\\.|[^"\\])*)"/g)) keys.add(match[1]);
  }
  const missing = [...keys].filter((key) => !hasSpanish(key));
  assert.deepEqual(missing, []);
  const source = fs.readFileSync(new URL("../public/packet-i18n.js", import.meta.url), "utf8");
  assert.match(source, /TEXTO PROVISIONAL/);
});

test("a direct-deposit step 3 total uses the 2026 Form W-4 amounts", async () => {
  const harness = await start();
  try {
    const submitted = await request(harness.base, "/api/apply", { method: "POST", ip: "203.0.113.60", body: application() });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "math.admin", name: "Math Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.61",
      body: { username: "math.admin", pin: "correct-horse" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    const hired = await request(harness.base, `/api/hire/${hireToken(sent.data.url)}`, {
      method: "POST",
      body: packet({
        w4: {
          exempt: false,
          filingStatus: "married_joint",
          step2: "two_jobs",
          claimDependents: true,
          qualifyingChildren: 2,
          otherDependents: 1,
          otherCredits: "25.50",
          otherIncome: "100",
          deductions: "0",
          extraWithholding: "10",
        },
      }),
    });
    assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
    const row = harness.db.prepare("SELECT step3_total_cents, step4a_cents, step4c_cents, step2 FROM new_hire_packets").get();
    assert.equal(row.step3_total_cents, 2 * 220000 + 50000 + 2550);
    assert.equal(row.step4a_cents, 10000);
    assert.equal(row.step4c_cents, 1000);
    assert.equal(row.step2, "two_jobs");
  } finally {
    await harness.close();
  }
});

test("ciphertext is not a copy of the plaintext", () => {
  const stored = encryptString("9876543210");
  assert.equal(stored.includes("9876543210"), false);
  assert.equal(decryptString(stored), "9876543210");
  assert.notEqual(crypto.createHash("sha256").update(stored).digest("hex"), crypto.createHash("sha256").update("9876543210").digest("hex"));
});
