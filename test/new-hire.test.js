process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";
import { decryptString, encryptString, maskSsn, maskTail, routingChecksumOk } from "../server/field-crypto.js";
import { HIRE_COPY } from "../public/hire-content.js";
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

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const SIGNATURE_PNG = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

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
    assert.match(hirePage.text, /1099 \/ W-9/);
    assert.doesNotMatch(hirePage.text, /Form W-4/);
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
    delete noSignature.signaturePng;
    const missingSignature = await request(base, `/api/hire/${live}`, { method: "POST", body: noSignature });
    assert.equal(missingSignature.response.status, 400);
    assert.match(missingSignature.data.error, /Signature is required/);

    const badSsn = await request(base, `/api/hire/${live}`, { method: "POST", body: packet({ ssn: "000-00-0000" }) });
    assert.equal(badSsn.response.status, 400);
    assert.match(badSsn.data.error, /TIN must be 9 numbers/);
    assert.equal(JSON.stringify(badSsn.data).includes("000-00-0000"), false);

    const noClass = packet();
    noClass.w9.taxClass = "";
    const taxClass = await request(base, `/api/hire/${live}`, { method: "POST", body: noClass });
    assert.equal(taxClass.response.status, 400);
    assert.match(taxClass.data.error, /tax classification/i);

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
    assert.equal(row.ack_version, "2026-12-15");
    assert.equal(row.ack_handbook, 0);
    assert.equal(decryptString(row.signature_png_ciphertext), SIGNATURE_PNG);
    assert.equal(raw.includes(Buffer.from("data:image/png;base64,")), false);
    assert.equal(row.tax_form, "w9");
    assert.equal(row.w9_tax_class, "individual");
    assert.equal(row.w9_certified, 1);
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
    assert.equal(viewed.data.w9.tinMasked, "***-**-6789");
    assert.equal(viewed.data.w9.taxClass, "individual");
    assert.equal(viewed.data.w9.certified, true);
    assert.equal(viewed.data.w4, null);
    assert.equal(viewed.data.directDeposit.accountMasked.endsWith("3210"), true);
    assert.equal(JSON.stringify(viewed.data).includes("123-45-6789"), false);
    assert.equal(JSON.stringify(viewed.data).includes("123456789"), false);
    assert.equal(JSON.stringify(viewed.data).includes("9876543210"), false);
    assert.equal(viewed.data.section2Collected, false);
    assert.equal(viewed.data.texasStateWithholding, false);
    assert.equal(viewed.data.acknowledgements.version, "2026-12-15");
    assert.equal(viewed.data.signaturePng, SIGNATURE_PNG);
    assert.equal(viewed.data.acknowledgements.atWill, true);
    assert.equal(viewed.data.acknowledgements.handbook, undefined);
    assert.equal(viewed.data.acknowledgements.truthful, true);
    assert.match(viewed.data.signedAt, /^\d{4}-\d{2}-\d{2}T/);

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
    assert.match(audits.find((entry) => entry.action === "new_hire.reveal").after_json, /Social Security number, ITIN, or EIN/);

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
    assert.equal(workerPacket.data.packet.w9.tinMasked, "***-**-6789");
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
  assert.doesNotMatch(source, /PLACEHOLDER:|TEXTO PROVISIONAL/);
});

test("a new-hire packet stores the 1099 / W-9 and leaves a blank tax number optional", async () => {
  const harness = await start();
  try {
    const applyPage = await request(harness.base, "/apply");
    assert.equal(applyPage.response.status, 200);
    assert.doesNotMatch(applyPage.text, /name="ssn"/);
    const submitted = await request(harness.base, "/api/apply", { method: "POST", ip: "203.0.113.60", body: application() });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "blank.admin", name: "Blank Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.61",
      body: { username: "blank.admin", pin: "correct-horse" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    const hired = await request(harness.base, `/api/hire/${hireToken(sent.data.url)}`, {
      method: "POST",
      body: packet({ ssn: "" }),
    });
    assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
    const row = harness.db.prepare("SELECT tax_form, w9_tax_class, ssn_ciphertext FROM new_hire_packets").get();
    assert.equal(row.tax_form, "w9");
    assert.equal(row.w9_tax_class, "individual");
    assert.equal(row.ssn_ciphertext, null);
    const viewed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: login.data.token });
    assert.equal(viewed.response.status, 200);
    assert.equal(viewed.data.w9.tinOnFile, false);
    assert.equal(viewed.data.w9.tinMasked, "");
    const revealed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet/reveal`, {
      method: "POST",
      token: login.data.token,
      body: { field: "ssn" },
    });
    assert.equal(revealed.response.status, 404);
  } finally {
    await harness.close();
  }
});

test("an entered ITIN is encrypted and only an admin can open it", async () => {
  const harness = await start();
  try {
    const submitted = await request(harness.base, "/api/apply", {
      method: "POST",
      ip: "203.0.113.62",
      body: application({ email: "itin.fake@example.com" }),
    });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "itin.admin", name: "ITIN Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.63",
      body: { username: "itin.admin", pin: "correct-horse" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    const itin = "912-70-1234";
    const hired = await request(harness.base, `/api/hire/${hireToken(sent.data.url)}`, {
      method: "POST",
      body: packet({ ssn: itin, w9: { businessName: "Fake LLC", taxClass: "llc", certified: true } }),
    });
    assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
    assert.equal(JSON.stringify(hired.data).includes("912701234"), false);
    const raw = fs.readFileSync(harness.dbPath);
    assert.equal(raw.includes(Buffer.from("912701234")), false);
    assert.equal(raw.includes(Buffer.from(itin)), false);
    const row = harness.db.prepare("SELECT ssn_ciphertext, w9_business_name, w9_tax_class FROM new_hire_packets").get();
    assert.equal(decryptString(row.ssn_ciphertext), "912701234");
    assert.equal(row.w9_business_name, "Fake LLC");
    assert.equal(row.w9_tax_class, "llc");
    const viewed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: login.data.token });
    assert.equal(viewed.data.w9.tinMasked, "***-**-1234");
    assert.equal(JSON.stringify(viewed.data).includes("912701234"), false);
    const revealed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet/reveal`, {
      method: "POST",
      token: login.data.token,
      body: { field: "ssn" },
    });
    assert.equal(revealed.response.status, 200);
    assert.equal(revealed.data.value, "912-70-1234");
    const audit = harness.db.prepare("SELECT after_json FROM admin_audit WHERE action = 'new_hire.reveal'").get();
    assert.equal(audit.after_json.includes("912701234"), false);
    assert.equal(audit.after_json.includes("912-70-1234"), false);
  } finally {
    await harness.close();
  }
});

test("new-hire form wording renders from the content file", async () => {
  const harness = await start();
  try {
    const page = await request(harness.base, `/hire/${"c".repeat(43)}`);
    assert.equal(page.response.status, 200);
    assert.match(page.text, /name="ssn"/);
    assert.match(page.text, /1099 \/ W-9/);
    assert.doesNotMatch(page.text, /Form W-4/);
    assert.match(page.text, /Section 2/);
    for (const sentence of [
      HIRE_COPY.w9.nameHelp,
      HIRE_COPY.w9.certification,
      HIRE_COPY.i9.attestation,
      HIRE_COPY.i9.sectionHelp,
      HIRE_COPY.deposit.authorization,
      HIRE_COPY.ack.atWill,
      HIRE_COPY.ack.truthful,
    ]) {
      assert.equal(page.text.includes(sentence), true, sentence.slice(0, 48));
    }
    assert.match(page.text, /Last Name \(Family Name\)/);
    assert.match(page.text, /U\.S\. Social Security Number/);
    assert.match(page.text, /SSN, ITIN, or EIN/);
    assert.doesNotMatch(page.text, /ITIN, or EIN \(optional\)/);
    assert.doesNotMatch(page.text, /You can leave this blank and continue/);
    assert.match(page.text, /id="packet-w9-certified"/);
    assert.match(page.text, /id="packet-w9-business"/);
    assert.match(page.text, /id="packet-w9-class"/);
    assert.equal((page.text.match(/id="w9-business"/g) || []).length, 1);
    assert.equal((page.text.match(/id="w9-class"/g) || []).length, 1);
    assert.match(page.text, /id="signature-pad"/);
    assert.equal(page.text.includes('id="signature"'), false);
    assert.doesNotMatch(page.text, /Placeholder\.|PLACEHOLDER:|LEGAL REVIEW NEEDED|employee handbook/i);
    const source = fs.readFileSync(new URL("../public/hire-content.js", import.meta.url), "utf8");
    assert.doesNotMatch(source, /LEGAL REVIEW NEEDED|PLACEHOLDER:/);
  } finally {
    await harness.close();
  }
});

test("a new hire chooses direct deposit, a mailed check, or office pickup", async () => {
  const hirePage = fs.readFileSync(new URL("../public/hire.html", import.meta.url), "utf8");
  assert.match(hirePage, /name="payMethod" value="direct_deposit"/);
  assert.match(hirePage, /name="payMethod" value="check_mail"/);
  assert.match(hirePage, /name="payMethod" value="check_pickup"/);
  assert.doesNotMatch(hirePage, /Placeholder\.|PLACEHOLDER:|employee handbook/i);
  const view = fs.readFileSync(new URL("../public/packet-view.js", import.meta.url), "utf8");
  assert.match(view, /Pay method: Check by mail/);
  assert.match(view, /Pay method: Check pickup at office/);
  assert.match(view, /Direct deposit: not set up/);

  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "pay.admin", name: "Pay Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.70",
      body: { username: "pay.admin", pin: "correct-horse" },
    });
    assert.equal(login.response.status, 200, login.data?.error || login.text);

    async function offered(ip, email) {
      const submitted = await request(harness.base, "/api/apply", {
        method: "POST",
        ip,
        body: application({ email }),
      });
      assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
      const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
        method: "POST",
        token: login.data.token,
        body: {},
      });
      assert.equal(sent.response.status, 201, sent.data?.error || sent.text);
      return { id: submitted.data.id, link: hireToken(sent.data.url) };
    }

    const depositOffer = await offered("203.0.113.71", "deposit.fake@example.com");
    const missingMethod = packet();
    delete missingMethod.directDeposit.payMethod;
    const missing = await request(harness.base, `/api/hire/${depositOffer.link}`, { method: "POST", body: missingMethod });
    assert.equal(missing.response.status, 400);
    assert.match(missing.data.error, /how you want to be paid/i);

    const noAck = packet();
    noAck.directDeposit.acknowledged = false;
    const unchecked = await request(harness.base, `/api/hire/${depositOffer.link}`, { method: "POST", body: noAck });
    assert.equal(unchecked.response.status, 400);
    assert.match(unchecked.data.error, /direct-deposit authorization/i);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);

    const deposited = await request(harness.base, `/api/hire/${depositOffer.link}`, { method: "POST", body: packet() });
    assert.equal(deposited.response.status, 201, deposited.data?.error || deposited.text);
    const depositRow = harness.db.prepare("SELECT pay_method, deposit_ack, bank_name, routing_ciphertext FROM new_hire_packets WHERE application_id = ?").get(depositOffer.id);
    assert.equal(depositRow.pay_method, "direct_deposit");
    assert.equal(depositRow.deposit_ack, 1);
    assert.equal(depositRow.bank_name, "Fake Bank");
    assert.equal(decryptString(depositRow.routing_ciphertext), "111000025");
    const depositView = await request(harness.base, `/api/admin/applicants/${depositOffer.id}/packet`, { token: login.data.token });
    assert.equal(depositView.response.status, 200);
    assert.equal(depositView.data.directDeposit.payMethod, "direct_deposit");
    assert.equal(depositView.data.directDeposit.acknowledged, true);
    assert.equal(depositView.data.directDeposit.accountMasked.endsWith("3210"), true);
    assert.equal(depositView.data.acknowledgements.depositAuthorization, true);
    assert.equal(depositView.data.acknowledgements.atWill, true);
    assert.equal(depositView.data.acknowledgements.truthful, true);

    const mailOffer = await offered("203.0.113.72", "mail.fake@example.com");
    const mailed = await request(harness.base, `/api/hire/${mailOffer.link}`, {
      method: "POST",
      body: packet({ directDeposit: { payMethod: "check_mail" } }),
    });
    assert.equal(mailed.response.status, 201, mailed.data?.error || mailed.text);
    const mailRow = harness.db.prepare("SELECT pay_method, deposit_ack, bank_name, account_type, routing_ciphertext, account_ciphertext FROM new_hire_packets WHERE application_id = ?").get(mailOffer.id);
    assert.equal(mailRow.pay_method, "check_mail");
    assert.equal(mailRow.deposit_ack, 0);
    assert.equal(mailRow.bank_name, "");
    assert.equal(mailRow.account_type, "");
    assert.equal(mailRow.routing_ciphertext, null);
    assert.equal(mailRow.account_ciphertext, null);
    const mailView = await request(harness.base, `/api/admin/applicants/${mailOffer.id}/packet`, { token: login.data.token });
    assert.equal(mailView.data.directDeposit.payMethod, "check_mail");
    assert.equal(mailView.data.directDeposit.acknowledged, false);
    assert.equal(mailView.data.directDeposit.routingMasked, "");
    assert.equal(mailView.data.directDeposit.bankName, "");
    assert.equal(mailView.data.acknowledgements.atWill, true);
    assert.equal(mailView.data.acknowledgements.truthful, true);
    assert.equal(mailView.data.acknowledgements.depositAuthorization, false);
    assert.equal(mailView.data.acknowledgements.handbook, undefined);

    const pickupOffer = await offered("203.0.113.73", "pickup.fake@example.com");
    const sneakyAccount = "444455556666";
    const pickedUp = await request(harness.base, `/api/hire/${pickupOffer.link}`, {
      method: "POST",
      body: packet({
        directDeposit: {
          payMethod: "check_pickup",
          bankName: "Do Not Store Bank",
          routingNumber: "111000025",
          accountNumber: sneakyAccount,
          accountType: "savings",
          acknowledged: false,
        },
      }),
    });
    assert.equal(pickedUp.response.status, 201, pickedUp.data?.error || pickedUp.text);
    const pickupRow = harness.db.prepare("SELECT pay_method, deposit_ack, bank_name, routing_ciphertext, account_ciphertext FROM new_hire_packets WHERE application_id = ?").get(pickupOffer.id);
    assert.equal(pickupRow.pay_method, "check_pickup");
    assert.equal(pickupRow.deposit_ack, 0);
    assert.equal(pickupRow.bank_name, "");
    assert.equal(pickupRow.routing_ciphertext, null);
    assert.equal(pickupRow.account_ciphertext, null);
    const raw = fs.readFileSync(harness.dbPath);
    assert.equal(raw.includes(Buffer.from(sneakyAccount)), false);
    assert.equal(raw.includes(Buffer.from("Do Not Store Bank")), false);
    const pickupView = await request(harness.base, `/api/admin/applicants/${pickupOffer.id}/packet`, { token: login.data.token });
    assert.equal(pickupView.data.directDeposit.payMethod, "check_pickup");
    assert.equal(pickupView.data.directDeposit.accountMasked, "");
    assert.equal(JSON.stringify(pickupView.data).includes(sneakyAccount), false);
  } finally {
    await harness.close();
  }
});

test("an older packet table accepts a pay method without bank details", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-hire-old-"));
  const dbPath = path.join(dir, "app.sqlite");
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE new_hire_packets (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL UNIQUE,
      employee_id TEXT,
      created_at TEXT NOT NULL,
      signed_at TEXT NOT NULL,
      signature_name TEXT NOT NULL,
      first_name TEXT NOT NULL,
      middle_initial TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL,
      other_last_names TEXT NOT NULL DEFAULT '',
      address1 TEXT NOT NULL,
      address2 TEXT NOT NULL DEFAULT '',
      postal_city TEXT NOT NULL,
      postal_state TEXT NOT NULL,
      postal_zip TEXT NOT NULL,
      ssn_ciphertext TEXT NOT NULL,
      dob_ciphertext TEXT NOT NULL,
      filing_status TEXT NOT NULL DEFAULT '' CHECK (filing_status IN ('', 'single', 'married_joint', 'head')),
      w4_exempt INTEGER NOT NULL CHECK (w4_exempt IN (0, 1)),
      step2 TEXT NOT NULL CHECK (step2 IN ('none', 'estimator', 'worksheet', 'two_jobs')),
      step3_children INTEGER NOT NULL CHECK (step3_children >= 0 AND step3_children <= 15),
      step3_other_dependents INTEGER NOT NULL CHECK (step3_other_dependents >= 0 AND step3_other_dependents <= 15),
      step3_other_credits_cents INTEGER NOT NULL CHECK (step3_other_credits_cents >= 0),
      step3_total_cents INTEGER NOT NULL CHECK (step3_total_cents >= 0),
      step4a_cents INTEGER NOT NULL CHECK (step4a_cents >= 0),
      step4b_cents INTEGER NOT NULL CHECK (step4b_cents >= 0),
      step4c_cents INTEGER NOT NULL CHECK (step4c_cents >= 0),
      citizenship TEXT NOT NULL CHECK (citizenship IN (
        'citizen', 'noncitizen_national', 'permanent_resident', 'authorized_alien'
      )),
      work_auth_until TEXT NOT NULL DEFAULT '',
      i9_document TEXT NOT NULL CHECK (i9_document IN ('none', 'a_number', 'i94', 'passport')),
      a_number_ciphertext TEXT,
      i94_ciphertext TEXT,
      passport_ciphertext TEXT,
      passport_country TEXT NOT NULL DEFAULT '',
      preparer_used INTEGER NOT NULL CHECK (preparer_used IN (0, 1)),
      preparer_first_name TEXT NOT NULL DEFAULT '',
      preparer_last_name TEXT NOT NULL DEFAULT '',
      preparer_address1 TEXT NOT NULL DEFAULT '',
      preparer_address2 TEXT NOT NULL DEFAULT '',
      preparer_city TEXT NOT NULL DEFAULT '',
      preparer_state TEXT NOT NULL DEFAULT '',
      preparer_zip TEXT NOT NULL DEFAULT '',
      preparer_signature TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL,
      routing_ciphertext TEXT NOT NULL,
      account_ciphertext TEXT NOT NULL,
      account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'savings')),
      deposit_ack INTEGER NOT NULL CHECK (deposit_ack = 1),
      packet_ack INTEGER NOT NULL CHECK (packet_ack = 1),
      ack_version TEXT NOT NULL,
      emergency_name TEXT NOT NULL,
      emergency_relationship TEXT NOT NULL,
      emergency_phone TEXT NOT NULL,
      w4_revision TEXT NOT NULL,
      i9_revision TEXT NOT NULL
    );
  `);
  raw.close();
  const db = openDatabase(dbPath);
  try {
    const columns = db.prepare("PRAGMA table_info(new_hire_packets)").all();
    assert.equal(columns.find((column) => column.name === "routing_ciphertext").notnull, 0);
    assert.equal(columns.find((column) => column.name === "account_ciphertext").notnull, 0);
    assert.ok(columns.some((column) => column.name === "pay_method"));
    const app = createApp(db, { trustProxy: true });
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    try {
      const submitted = await request(base, "/api/apply", {
        method: "POST",
        ip: "203.0.113.80",
        body: application({ email: "oldschema.fake@example.com" }),
      });
      assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
      await createEmployee(db, { username: "old.admin", name: "Old Admin", pin: "correct-horse", role: "admin" });
      const login = await request(base, "/api/login", {
        method: "POST",
        ip: "203.0.113.81",
        body: { username: "old.admin", pin: "correct-horse" },
      });
      const sent = await request(base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
        method: "POST",
        token: login.data.token,
        body: {},
      });
      const hired = await request(base, `/api/hire/${hireToken(sent.data.url)}`, {
        method: "POST",
        body: packet({ directDeposit: { payMethod: "check_mail" } }),
      });
      assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
      const row = db.prepare("SELECT pay_method, routing_ciphertext, deposit_ack FROM new_hire_packets").get();
      assert.equal(row.pay_method, "check_mail");
      assert.equal(row.routing_ciphertext, null);
      assert.equal(row.deposit_ack, 0);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing, non-PNG, or oversized signature is rejected", async () => {
  const harness = await start();
  try {
    const submitted = await request(harness.base, "/api/apply", { method: "POST", ip: "203.0.113.70", body: application() });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "sign.admin", name: "Sign Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.71",
      body: { username: "sign.admin", pin: "correct-horse" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    assert.equal(sent.response.status, 201, sent.data?.error || sent.text);
    const live = hireToken(sent.data.url);

    const missing = packet();
    delete missing.signaturePng;
    const noInk = await request(harness.base, `/api/hire/${live}`, { method: "POST", body: missing });
    assert.equal(noInk.response.status, 400);
    assert.match(noInk.data.error, /Signature is required/);

    const jpeg = packet({
      signaturePng: `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`,
    });
    const notPng = await request(harness.base, `/api/hire/${live}`, { method: "POST", body: jpeg });
    assert.equal(notPng.response.status, 400);
    assert.match(notPng.data.error, /PNG image/);

    const labeled = packet({
      signaturePng: `data:image/png;base64,${Buffer.from("not-a-real-png!!").toString("base64")}`,
    });
    const fakePng = await request(harness.base, `/api/hire/${live}`, { method: "POST", body: labeled });
    assert.equal(fakePng.response.status, 400);
    assert.match(fakePng.data.error, /PNG image/);

    const bulky = Buffer.alloc(200 * 1024 + 1, 0);
    TINY_PNG.copy(bulky);
    const oversized = await request(harness.base, `/api/hire/${live}`, {
      method: "POST",
      body: packet({ signaturePng: `data:image/png;base64,${bulky.toString("base64")}` }),
    });
    assert.equal(oversized.response.status, 400, oversized.data?.error || oversized.text);
    assert.match(oversized.data.error, /under 200 KB/);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);
  } finally {
    await harness.close();
  }
});

test("a valid signature is stored with the server time and an admin can view it", async () => {
  const harness = await start();
  try {
    const submitted = await request(harness.base, "/api/apply", { method: "POST", ip: "203.0.113.80", body: application() });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "view.admin", name: "View Admin", pin: "correct-horse", role: "admin" });
    await createEmployee(harness.db, { username: "view.crew", name: "View Crew", pin: "246810" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.81",
      body: { username: "view.admin", pin: "correct-horse" },
    });
    const crewLogin = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.82",
      body: { username: "view.crew", pin: "246810" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    const live = hireToken(sent.data.url);
    const dated = packet({ signedAt: "1999-01-01T00:00:00.000Z" });
    const rejectedDate = await request(harness.base, `/api/hire/${live}`, { method: "POST", body: dated });
    assert.equal(rejectedDate.response.status, 400);
    assert.match(rejectedDate.data.error, /Unknown field/);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM new_hire_packets").get().n, 0);

    const before = Date.now();
    const hired = await request(harness.base, `/api/hire/${live}`, { method: "POST", body: packet() });
    const after = Date.now();
    assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
    const signedMs = Date.parse(hired.data.signedAt);
    assert.equal(Number.isNaN(signedMs), false);
    assert.equal(signedMs >= before && signedMs <= after, true);
    assert.equal(hired.data.signedAt.includes("1999"), false);

    const row = harness.db.prepare("SELECT signed_at, signature_png_ciphertext, ack_at_will, ack_handbook, ack_truthful FROM new_hire_packets").get();
    assert.equal(row.signed_at, hired.data.signedAt);
    assert.equal(decryptString(row.signature_png_ciphertext), SIGNATURE_PNG);
    assert.equal(row.ack_at_will, 1);
    assert.equal(row.ack_handbook, 0);
    assert.equal(row.ack_truthful, 1);
    const files = [harness.dbPath, `${harness.dbPath}-wal`, `${harness.dbPath}-shm`].filter((file) => fs.existsSync(file));
    const disk = Buffer.concat(files.map((file) => fs.readFileSync(file)));
    assert.equal(disk.includes(Buffer.from("data:image/png;base64,")), false);

    const crew = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: crewLogin.data.token });
    assert.equal(crew.response.status, 403);
    assert.equal(JSON.stringify(crew.data).includes("data:image/png"), false);

    const viewed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: login.data.token });
    assert.equal(viewed.response.status, 200);
    assert.equal(viewed.data.signaturePng, SIGNATURE_PNG);
    assert.equal(viewed.data.signedAt, row.signed_at);
    assert.match(viewed.data.signedCentral, /CT$/);
    assert.equal(viewed.data.acknowledgements.atWill, true);
  } finally {
    await harness.close();
  }
});

test("an older packet that stored a handbook acknowledgement still opens", async () => {
  const harness = await start();
  try {
    const submitted = await request(harness.base, "/api/apply", { method: "POST", ip: "203.0.113.84", body: application() });
    assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
    await createEmployee(harness.db, { username: "old.admin", name: "Old Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.85",
      body: { username: "old.admin", pin: "correct-horse" },
    });
    const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
      method: "POST",
      token: login.data.token,
      body: {},
    });
    const hired = await request(harness.base, `/api/hire/${hireToken(sent.data.url)}`, { method: "POST", body: packet() });
    assert.equal(hired.response.status, 201, hired.data?.error || hired.text);
    harness.db.prepare("UPDATE new_hire_packets SET ack_handbook = 1, ack_version = 'placeholder-2'").run();
    const viewed = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: login.data.token });
    assert.equal(viewed.response.status, 200, viewed.data?.error || viewed.text);
    assert.equal(viewed.data.acknowledgements.handbook, undefined);
    assert.equal(viewed.data.directDeposit.payMethod, "direct_deposit");
    assert.equal(viewed.data.acknowledgements.atWill, true);
    assert.equal(viewed.data.acknowledgements.truthful, true);
    assert.equal(viewed.data.signaturePng, SIGNATURE_PNG);
    assert.equal(JSON.stringify(viewed.data).toLowerCase().includes("handbook"), false);
    assert.equal(harness.db.prepare("SELECT ack_handbook FROM new_hire_packets").get().ack_handbook, 1);
  } finally {
    await harness.close();
  }
});

test("an older packet with no pay method and a stored handbook value still opens", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-hire-legacy-"));
  const dbPath = path.join(dir, "app.sqlite");
  const applicationId = crypto.randomUUID();
  const raw = new Database(dbPath);
  raw.exec(`
    CREATE TABLE new_hire_packets (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL UNIQUE,
      employee_id TEXT,
      created_at TEXT NOT NULL,
      signed_at TEXT NOT NULL,
      signature_name TEXT NOT NULL,
      first_name TEXT NOT NULL,
      middle_initial TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL,
      other_last_names TEXT NOT NULL DEFAULT '',
      address1 TEXT NOT NULL,
      address2 TEXT NOT NULL DEFAULT '',
      postal_city TEXT NOT NULL,
      postal_state TEXT NOT NULL,
      postal_zip TEXT NOT NULL,
      ssn_ciphertext TEXT NOT NULL,
      dob_ciphertext TEXT NOT NULL,
      filing_status TEXT NOT NULL DEFAULT '' CHECK (filing_status IN ('', 'single', 'married_joint', 'head')),
      w4_exempt INTEGER NOT NULL CHECK (w4_exempt IN (0, 1)),
      step2 TEXT NOT NULL CHECK (step2 IN ('none', 'estimator', 'worksheet', 'two_jobs')),
      step3_children INTEGER NOT NULL CHECK (step3_children >= 0 AND step3_children <= 15),
      step3_other_dependents INTEGER NOT NULL CHECK (step3_other_dependents >= 0 AND step3_other_dependents <= 15),
      step3_other_credits_cents INTEGER NOT NULL CHECK (step3_other_credits_cents >= 0),
      step3_total_cents INTEGER NOT NULL CHECK (step3_total_cents >= 0),
      step4a_cents INTEGER NOT NULL CHECK (step4a_cents >= 0),
      step4b_cents INTEGER NOT NULL CHECK (step4b_cents >= 0),
      step4c_cents INTEGER NOT NULL CHECK (step4c_cents >= 0),
      citizenship TEXT NOT NULL CHECK (citizenship IN (
        'citizen', 'noncitizen_national', 'permanent_resident', 'authorized_alien'
      )),
      work_auth_until TEXT NOT NULL DEFAULT '',
      i9_document TEXT NOT NULL CHECK (i9_document IN ('none', 'a_number', 'i94', 'passport')),
      a_number_ciphertext TEXT,
      i94_ciphertext TEXT,
      passport_ciphertext TEXT,
      passport_country TEXT NOT NULL DEFAULT '',
      preparer_used INTEGER NOT NULL CHECK (preparer_used IN (0, 1)),
      preparer_first_name TEXT NOT NULL DEFAULT '',
      preparer_last_name TEXT NOT NULL DEFAULT '',
      preparer_address1 TEXT NOT NULL DEFAULT '',
      preparer_address2 TEXT NOT NULL DEFAULT '',
      preparer_city TEXT NOT NULL DEFAULT '',
      preparer_state TEXT NOT NULL DEFAULT '',
      preparer_zip TEXT NOT NULL DEFAULT '',
      preparer_signature TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL,
      routing_ciphertext TEXT NOT NULL,
      account_ciphertext TEXT NOT NULL,
      account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'savings')),
      deposit_ack INTEGER NOT NULL CHECK (deposit_ack = 1),
      packet_ack INTEGER NOT NULL CHECK (packet_ack = 1),
      ack_version TEXT NOT NULL,
      emergency_name TEXT NOT NULL,
      emergency_relationship TEXT NOT NULL,
      emergency_phone TEXT NOT NULL,
      w4_revision TEXT NOT NULL,
      i9_revision TEXT NOT NULL
    );
  `);
  raw.exec("ALTER TABLE new_hire_packets ADD COLUMN signature_png_ciphertext TEXT");
  raw.exec("ALTER TABLE new_hire_packets ADD COLUMN ack_handbook INTEGER NOT NULL DEFAULT 0");
  raw.prepare(`
    INSERT INTO new_hire_packets (
      id, application_id, created_at, signed_at, signature_name,
      first_name, last_name, address1, postal_city, postal_state, postal_zip,
      ssn_ciphertext, dob_ciphertext, w4_exempt, step2,
      step3_children, step3_other_dependents, step3_other_credits_cents, step3_total_cents,
      step4a_cents, step4b_cents, step4c_cents,
      citizenship, i9_document, preparer_used,
      bank_name, routing_ciphertext, account_ciphertext, account_type, deposit_ack, packet_ack, ack_version,
      emergency_name, emergency_relationship, emergency_phone, w4_revision, i9_revision,
      signature_png_ciphertext, ack_handbook
    ) VALUES (
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, 0, 'none',
      0, 0, 0, 0,
      0, 0, 0,
      'citizen', 'none', 0,
      ?, ?, ?, 'checking', 1, 1, 'placeholder-2',
      ?, ?, ?, '2026', '01/20/25',
      ?, 1
    )
  `).run(
    crypto.randomUUID(),
    applicationId,
    "2026-01-02T15:00:00.000Z",
    "2026-01-02T15:00:00.000Z",
    "Legacy Applicant",
    "Legacy",
    "Applicant",
    "9 Old Road",
    "Dallas",
    "TX",
    "75201",
    encryptString("123-45-6789"),
    encryptString("1990-04-02"),
    "Legacy Bank",
    encryptString("111000025"),
    encryptString("9876543210"),
    "Pat Example",
    "Sibling",
    "214-555-0198",
    encryptString(SIGNATURE_PNG),
  );
  raw.close();
  const db = openDatabase(dbPath);
  try {
    const kept = db.prepare("SELECT pay_method, ack_handbook, bank_name, signature_png_ciphertext FROM new_hire_packets").get();
    assert.equal(kept.pay_method, "direct_deposit");
    assert.equal(kept.ack_handbook, 1);
    assert.equal(kept.bank_name, "Legacy Bank");
    assert.equal(decryptString(kept.signature_png_ciphertext), SIGNATURE_PNG);
    const app = createApp(db, { trustProxy: true });
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;
    try {
      const submitted = await request(base, "/api/apply", {
        method: "POST",
        ip: "203.0.113.90",
        body: application({ email: "legacy.packet@example.com" }),
      });
      assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
      db.prepare("UPDATE new_hire_packets SET application_id = ?").run(submitted.data.id);
      await createEmployee(db, { username: "legacy.admin", name: "Legacy Admin", pin: "correct-horse", role: "admin" });
      const login = await request(base, "/api/login", {
        method: "POST",
        ip: "203.0.113.91",
        body: { username: "legacy.admin", pin: "correct-horse" },
      });
      assert.equal(login.response.status, 200, login.data?.error || login.text);
      const viewed = await request(base, `/api/admin/applicants/${submitted.data.id}/packet`, { token: login.data.token });
      assert.equal(viewed.response.status, 200, viewed.data?.error || viewed.text);
      assert.equal(viewed.data.directDeposit.payMethod, "direct_deposit");
      assert.equal(viewed.data.directDeposit.bankName, "Legacy Bank");
      assert.equal(viewed.data.directDeposit.acknowledged, true);
      assert.equal(viewed.data.signaturePng, SIGNATURE_PNG);
      assert.equal(viewed.data.acknowledgements.handbook, undefined);
      assert.equal(viewed.data.acknowledgements.atWill, false);
      assert.equal(JSON.stringify(viewed.data).toLowerCase().includes("handbook"), false);
      assert.equal(db.prepare("SELECT ack_handbook, pay_method FROM new_hire_packets").get().ack_handbook, 1);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ciphertext is not a copy of the plaintext", () => {
  const stored = encryptString("9876543210");
  assert.equal(stored.includes("9876543210"), false);
  assert.equal(decryptString(stored), "9876543210");
  assert.notEqual(crypto.createHash("sha256").update(stored).digest("hex"), crypto.createHash("sha256").update("9876543210").digest("hex"));
});

test("an unchecked or omitted W-9 certification does not block the packet", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "cert.admin", name: "Cert Admin", pin: "correct-horse", role: "admin" });
    const login = await request(harness.base, "/api/login", {
      method: "POST",
      ip: "203.0.113.64",
      body: { username: "cert.admin", pin: "correct-horse" },
    });
    const token = login.data.token;

    async function offer(email) {
      const submitted = await request(harness.base, "/api/apply", {
        method: "POST",
        ip: "203.0.113.65",
        body: application({ email }),
      });
      assert.equal(submitted.response.status, 201, submitted.data?.error || submitted.text);
      const sent = await request(harness.base, `/api/admin/applicants/${submitted.data.id}/hire-link`, {
        method: "POST",
        token,
        body: {},
      });
      assert.equal(sent.response.status, 201, sent.data?.error || sent.text);
      return { id: submitted.data.id, token: hireToken(sent.data.url) };
    }

    const unchecked = await offer("unchecked.w9@example.com");
    const uncheckedBody = packet({ ssn: "", w9: { businessName: "", taxClass: "individual", certified: false } });
    const uncheckedSaved = await request(harness.base, `/api/hire/${unchecked.token}`, {
      method: "POST",
      body: uncheckedBody,
    });
    assert.equal(uncheckedSaved.response.status, 201, uncheckedSaved.data?.error || uncheckedSaved.text);
    const uncheckedRow = harness.db.prepare("SELECT w9_certified, ssn_ciphertext FROM new_hire_packets WHERE application_id = ?").get(unchecked.id);
    assert.equal(uncheckedRow.w9_certified, 0);
    assert.equal(uncheckedRow.ssn_ciphertext, null);
    const uncheckedView = await request(harness.base, `/api/admin/applicants/${unchecked.id}/packet`, { token });
    assert.equal(uncheckedView.response.status, 200);
    assert.equal(uncheckedView.data.w9.certified, false);

    const omitted = await offer("omitted.w9@example.com");
    const omittedBody = packet({ ssn: "" });
    delete omittedBody.w9.certified;
    const omittedSaved = await request(harness.base, `/api/hire/${omitted.token}`, {
      method: "POST",
      body: omittedBody,
    });
    assert.equal(omittedSaved.response.status, 201, omittedSaved.data?.error || omittedSaved.text);
    const omittedRow = harness.db.prepare("SELECT w9_certified FROM new_hire_packets WHERE application_id = ?").get(omitted.id);
    assert.equal(omittedRow.w9_certified, 0);
    const omittedView = await request(harness.base, `/api/admin/applicants/${omitted.id}/packet`, { token });
    assert.equal(omittedView.data.w9.certified, false);

    const checked = await offer("checked.w9@example.com");
    const checkedSaved = await request(harness.base, `/api/hire/${checked.token}`, {
      method: "POST",
      body: packet({ w9: { businessName: "", taxClass: "individual", certified: true } }),
    });
    assert.equal(checkedSaved.response.status, 201, checkedSaved.data?.error || checkedSaved.text);
    const checkedRow = harness.db.prepare("SELECT w9_certified FROM new_hire_packets WHERE application_id = ?").get(checked.id);
    assert.equal(checkedRow.w9_certified, 1);
    const checkedView = await request(harness.base, `/api/admin/applicants/${checked.id}/packet`, { token });
    assert.equal(checkedView.data.w9.certified, true);
  } finally {
    await harness.close();
  }
});
