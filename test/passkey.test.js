import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, deactivateEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { deviceLabelFromAgent } from "../server/passkeys.js";
import { openDatabase } from "../server/db.js";
import { createVirtualAuthenticator } from "./virtual-authenticator.js";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-passkey-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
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

async function request(base, urlPath, { method = "GET", token, body, userAgent } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (userAgent) headers["User-Agent"] = userAgent;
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

async function pinLogin(base, username, pin) {
  const result = await request(base, "/api/login", {
    method: "POST",
    body: { username, pin },
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.data.token;
}

async function enroll(base, token, authenticator, userAgent = IPHONE) {
  const options = await request(base, "/api/passkeys/register/options", {
    method: "POST",
    token,
    body: {},
    userAgent,
  });
  assert.equal(options.response.status, 200, JSON.stringify(options.data));
  const origin = new URL(base).origin;
  const attestation = authenticator.register({
    options: options.data,
    origin,
    rpID: options.data.rp.id,
  });
  const verified = await request(base, "/api/passkeys/register/verify", {
    method: "POST",
    token,
    body: attestation,
    userAgent,
  });
  assert.equal(verified.response.status, 200, JSON.stringify(verified.data));
  return verified.data;
}

async function passkeyLogin(base, authenticator, { credentialId, origin } = {}) {
  const options = await request(base, "/api/passkeys/login/options", { method: "POST", body: {} });
  assert.equal(options.response.status, 200, JSON.stringify(options.data));
  const assertion = authenticator.authenticate({
    options: options.data,
    origin: origin || new URL(base).origin,
    rpID: options.data.rpId,
    credentialId,
  });
  return request(base, "/api/passkeys/login/verify", { method: "POST", body: assertion });
}

test("device labels name the phone and the day", () => {
  const when = new Date("2026-12-13T18:00:00.000Z");
  assert.equal(deviceLabelFromAgent(IPHONE, when), "iPhone · Dec 13, 2026");
  assert.equal(
    deviceLabelFromAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile", when),
    "Android phone · Dec 13, 2026",
  );
  assert.equal(deviceLabelFromAgent("", when), "This phone · Dec 13, 2026");
});

test("a person enrolls after a PIN login, then signs in with the passkey, and the PIN still works", async () => {
  const harness = await start();
  const authenticator = createVirtualAuthenticator();
  try {
    await createEmployee(harness.db, { username: "passkey.crew", name: "Passkey Crew", pin: "246810" });
    const token = await pinLogin(harness.base, "passkey.crew", "246810");
    const enrolled = await enroll(harness.base, token, authenticator);
    assert.equal(enrolled.device.label, deviceLabelFromAgent(IPHONE, new Date()));
    const row = harness.db
      .prepare(
        `SELECT credential_id, public_key, sign_count, device_label, created_at, last_used_at, revoked_at
         FROM passkeys WHERE id = ?`,
      )
      .get(enrolled.device.id);
    assert.ok(row.credential_id.length > 10);
    assert.ok(row.public_key.length > 32);
    assert.equal(row.sign_count, 0);
    assert.equal(row.device_label, enrolled.device.label);
    assert.ok(row.created_at);
    assert.equal(row.last_used_at, null);
    assert.equal(row.revoked_at, null);

    const signedIn = await passkeyLogin(harness.base, authenticator);
    assert.equal(signedIn.response.status, 200, JSON.stringify(signedIn.data));
    assert.equal(signedIn.data.employee.username, "passkey.crew");
    assert.equal(signedIn.data.employee.name, "Passkey Crew");
    const me = await request(harness.base, "/api/me", { token: signedIn.data.token });
    assert.equal(me.response.status, 200);
    assert.equal(me.data.role, "employee");
    const used = harness.db.prepare("SELECT sign_count, last_used_at FROM passkeys WHERE id = ?").get(enrolled.device.id);
    assert.equal(used.sign_count, 1);
    assert.ok(used.last_used_at);

    const pinAgain = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "passkey.crew", pin: "246810" },
    });
    assert.equal(pinAgain.response.status, 200);
    assert.equal(pinAgain.data.employee.username, "passkey.crew");
    const mePin = await request(harness.base, "/api/me", { token: pinAgain.data.token });
    assert.equal(mePin.response.status, 200);
  } finally {
    await harness.close();
  }
});

test("an admin can see crew and admin phones and revoke one, and the PIN still signs in", async () => {
  const harness = await start();
  const crewAuth = createVirtualAuthenticator();
  const adminAuth = createVirtualAuthenticator();
  try {
    await createEmployee(harness.db, { username: "passkey.crew", name: "Passkey Crew", pin: "246810" });
    await createEmployee(harness.db, {
      username: "passkey.admin",
      name: "Passkey Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const crewToken = await pinLogin(harness.base, "passkey.crew", "246810");
    const adminToken = await pinLogin(harness.base, "passkey.admin", "correct-horse");
    const crewDevice = await enroll(harness.base, crewToken, crewAuth);
    const adminDevice = await enroll(harness.base, adminToken, adminAuth, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");

    const crewList = await request(harness.base, "/api/admin/passkeys", { token: crewToken });
    assert.equal(crewList.response.status, 403);

    const adminList = await request(harness.base, "/api/admin/passkeys", { token: adminToken });
    assert.equal(adminList.response.status, 200);
    const labels = adminList.data.devices.map((device) => `${device.username}:${device.label}`).sort();
    assert.deepEqual(labels, [`passkey.admin:${adminDevice.device.label}`, `passkey.crew:${crewDevice.device.label}`].sort());

    const revoked = await request(harness.base, `/api/admin/passkeys/${crewDevice.device.id}/revoke`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(revoked.response.status, 200, JSON.stringify(revoked.data));
    const audit = harness.db.prepare("SELECT action, actor FROM admin_audit WHERE action = 'passkey.revoke'").get();
    assert.equal(audit.action, "passkey.revoke");
    assert.match(audit.actor, /Passkey Admin/);

    const blocked = await passkeyLogin(harness.base, crewAuth);
    assert.equal(blocked.response.status, 401);
    assert.match(blocked.data.error, /PIN or password/);
    const pinStill = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "passkey.crew", pin: "246810" },
    });
    assert.equal(pinStill.response.status, 200);
    const me = await request(harness.base, "/api/me", { token: pinStill.data.token });
    assert.equal(me.response.status, 200);

    const again = await request(harness.base, `/api/admin/passkeys/${crewDevice.device.id}/revoke`, {
      method: "POST",
      token: adminToken,
      body: {},
    });
    assert.equal(again.response.status, 400);

    const adminSession = await passkeyLogin(harness.base, adminAuth);
    assert.equal(adminSession.response.status, 200);
    assert.equal(adminSession.data.employee.role, "admin");
    const adminApi = await request(harness.base, "/api/admin/passkeys", { token: adminSession.data.token });
    assert.equal(adminApi.response.status, 200);
    const crewRow = adminApi.data.devices.find((device) => device.id === crewDevice.device.id);
    assert.ok(crewRow.revokedAt);
  } finally {
    await harness.close();
  }
});

test("a deactivated person's passkey stops working and a bad origin does not sign in", async () => {
  const harness = await start();
  const authenticator = createVirtualAuthenticator();
  try {
    await createEmployee(harness.db, { username: "passkey.crew", name: "Passkey Crew", pin: "246810" });
    const token = await pinLogin(harness.base, "passkey.crew", "246810");
    await enroll(harness.base, token, authenticator);

    const options = await request(harness.base, "/api/passkeys/login/options", { method: "POST", body: {} });
    const evil = authenticator.authenticate({
      options: options.data,
      origin: "https://evil.example",
      rpID: options.data.rpId,
    });
    const rejected = await request(harness.base, "/api/passkeys/login/verify", { method: "POST", body: evil });
    assert.equal(rejected.response.status, 401);
    assert.equal(harness.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE revoked_at IS NULL").get().n >= 1, true);

    deactivateEmployee(harness.db, "passkey.crew", "test");
    const blocked = await passkeyLogin(harness.base, authenticator);
    assert.equal(blocked.response.status, 401);
    const pinBlocked = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "passkey.crew", pin: "246810" },
    });
    assert.equal(pinBlocked.response.status, 401);
  } finally {
    await harness.close();
  }
});

test("five bad fingerprint attempts lock the phone, and the name and PIN still use that same lock", async () => {
  const harness = await start();
  try {
    await createEmployee(harness.db, { username: "passkey.crew", name: "Passkey Crew", pin: "246810" });
    let last = null;
    for (let i = 0; i < 5; i += 1) {
      last = await request(harness.base, "/api/passkeys/login/verify", {
        method: "POST",
        body: { id: "not-a-real-passkey", response: {} },
      });
    }
    assert.equal(last.response.status, 429);
    assert.match(last.data.error, /Too many attempts/);
    const pin = await request(harness.base, "/api/login", {
      method: "POST",
      body: { username: "passkey.crew", pin: "246810" },
    });
    assert.equal(pin.response.status, 429);
  } finally {
    await harness.close();
  }
});

test("passkey enrollment requires a session and a challenge cannot be reused", async () => {
  const harness = await start();
  const authenticator = createVirtualAuthenticator();
  try {
    await createEmployee(harness.db, { username: "passkey.crew", name: "Passkey Crew", pin: "246810" });
    const anon = await request(harness.base, "/api/passkeys/register/options", { method: "POST", body: {} });
    assert.equal(anon.response.status, 401);

    const token = await pinLogin(harness.base, "passkey.crew", "246810");
    const options = await request(harness.base, "/api/passkeys/register/options", {
      method: "POST",
      token,
      body: {},
    });
    const attestation = authenticator.register({
      options: options.data,
      origin: new URL(harness.base).origin,
      rpID: options.data.rp.id,
    });
    const first = await request(harness.base, "/api/passkeys/register/verify", {
      method: "POST",
      token,
      body: attestation,
    });
    assert.equal(first.response.status, 200);
    const second = await request(harness.base, "/api/passkeys/register/verify", {
      method: "POST",
      token,
      body: attestation,
    });
    assert.equal(second.response.status, 400);

    const loginOptions = await request(harness.base, "/api/passkeys/login/options", { method: "POST", body: {} });
    const assertion = authenticator.authenticate({
      options: loginOptions.data,
      origin: new URL(harness.base).origin,
      rpID: loginOptions.data.rpId,
    });
    const ok = await request(harness.base, "/api/passkeys/login/verify", { method: "POST", body: assertion });
    assert.equal(ok.response.status, 200);
    const replay = await request(harness.base, "/api/passkeys/login/verify", { method: "POST", body: assertion });
    assert.equal(replay.response.status, 401);
  } finally {
    await harness.close();
  }
});
