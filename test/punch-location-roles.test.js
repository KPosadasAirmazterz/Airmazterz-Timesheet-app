process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";

const SITE = { lat: 32.7767, lng: -96.797 };
const ON_SITE = { latitude: 32.77672, longitude: -96.797 };
const OFF_SITE = { latitude: 32.79, longitude: -96.797 };
const OTHER_SITE = { latitude: 32.7555, longitude: -97.3308 };

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-punch-loc-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db);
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
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = {};
  }
  return { response, data, text };
}

function partnerPunches(payload) {
  return (payload.thisWeek?.days || []).flatMap((day) => day.punches || []);
}

function assertPartnerLocation(location, expected) {
  assert.equal(location.status, expected.status);
  if (expected.status === "captured") {
    assert.equal(location.latitude, expected.latitude);
    assert.equal(location.longitude, expected.longitude);
  } else {
    assert.equal(location.latitude, null);
    assert.equal(location.longitude, null);
  }
  assert.equal(Object.hasOwn(location, "accuracy"), false);
  assert.equal(Object.hasOwn(location, "mapUrl"), false);
}

async function seedWorld(db) {
  const admin = await createEmployee(db, {
    username: "office.admin",
    name: "Office Admin",
    pin: "correct-horse",
    role: "admin",
  });
  const worker = await createEmployee(db, { username: "ana.hvac", name: "Ana HVAC", pin: "246810" });
  const mate = await createEmployee(db, { username: "ben.metal", name: "Ben Metal", pin: "246811" });
  const outsider = await createEmployee(db, { username: "other.worker", name: "Other Worker", pin: "246814" });
  const site = createProject(db, { name: "North Yard", ownerId: admin.id });
  const otherSite = createProject(db, { name: "Other Yard", ownerId: admin.id });
  const company = createCompany(
    db,
    {
      name: "North Co",
      ownerId: admin.id,
      address: "100 Main St",
      city: "Dallas",
      siteLat: SITE.lat,
      siteLng: SITE.lng,
    },
    "test",
  );
  const otherCompany = createCompany(
    db,
    {
      name: "Other Co",
      ownerId: admin.id,
      address: "9 Hidden Rd",
      city: "Fort Worth",
      siteLat: 32.7555,
      siteLng: -97.3308,
    },
    "test",
  );
  assignProject(db, site.id, company.id, "test");
  assignProject(db, otherSite.id, otherCompany.id, "test");
  db.prepare(
    "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?",
  ).run(site.id, "Test Foreman", company.id, worker.id);
  db.prepare(
    "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?",
  ).run(site.id, "Other Foreman", company.id, mate.id);
  db.prepare(
    "UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?",
  ).run(otherSite.id, "Hidden Foreman", otherCompany.id, outsider.id);
  await setCompanyPortal(db, company.id, { username: "north.portal", pin: "135790", active: true }, "test");
  await setCompanyPortal(db, otherCompany.id, { username: "other.portal", pin: "246810", active: true }, "test");
  await addCompanyForeman(db, company.id, { name: "Test Foreman", pin: "222333" }, "test");
  await addCompanyForeman(db, company.id, { name: "Other Foreman", pin: "333444" }, "test");
  return { admin, worker, mate, outsider, site, otherSite, company, otherCompany };
}

async function punchClosed(base, token, inn, out) {
  const clockIn = await request(base, "/api/clock", {
    method: "POST",
    token,
    body: { action: "in", location: { status: "captured", ...inn, accuracy: 8 } },
  });
  assert.equal(clockIn.response.status, 200);
  const clockOut = await request(base, "/api/clock", {
    method: "POST",
    token,
    body: out
      ? { action: "out", location: { status: "captured", ...out, accuracy: 7 } }
      : { action: "out", location: { status: "no_location", reason: "GPS permission was denied." } },
  });
  assert.equal(clockOut.response.status, 200);
  return clockOut.data.punch;
}

test("each role gets punch location and the on-site flag only for punches already in scope", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const world = await seedWorld(db);

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "ana.hvac", pin: "246810" },
    });
    const mateLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "ben.metal", pin: "246811" },
    });
    const outsiderLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "other.worker", pin: "246814" },
    });
    await punchClosed(base, workerLogin.data.token, OFF_SITE, ON_SITE);
    await punchClosed(base, mateLogin.data.token, ON_SITE, null);
    await punchClosed(base, outsiderLogin.data.token, OTHER_SITE, OTHER_SITE);

    const workerWeek = await request(base, "/api/week", { token: workerLogin.data.token });
    assert.equal(workerWeek.response.status, 200);
    assert.equal(workerWeek.data.punches.length, 1);
    assert.equal(workerWeek.data.punches[0].clockInLocation.latitude, OFF_SITE.latitude);
    assert.equal(workerWeek.data.punches[0].clockInSite.status, "off_site");
    assert.equal(workerWeek.data.punches[0].clockOutSite.status, "on_site");
    assert.equal(workerWeek.text.includes("Ben Metal"), false);
    assert.equal(workerWeek.text.includes("Other Worker"), false);
    assert.equal(workerWeek.text.includes(String(OTHER_SITE.latitude)), false);

    const mateWeek = await request(base, "/api/week", { token: mateLogin.data.token });
    assert.equal(mateWeek.data.punches.length, 1);
    assert.equal(mateWeek.data.punches[0].clockInSite.status, "on_site");
    assert.equal(mateWeek.data.punches[0].clockOutLocation.status, "no_location");
    assert.equal(mateWeek.data.punches[0].clockOutSite, null);
    assert.equal(mateWeek.text.includes("Ana HVAC"), false);
    assert.equal(mateWeek.text.includes(String(OFF_SITE.latitude)), false);

    const workerAdmin = await request(base, "/api/admin/week", { token: workerLogin.data.token });
    assert.equal(workerAdmin.response.status, 403);
    const workerPortal = await request(base, `/api/portal/workers/${world.mate.id}`, {
      token: workerLogin.data.token,
    });
    assert.equal(workerPortal.response.status, 403);

    const partnerLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.portal", pin: "135790" },
    });
    const partnerView = await request(base, `/api/portal/workers/${world.worker.id}`, {
      token: partnerLogin.data.token,
    });
    assert.equal(partnerView.response.status, 200);
    const partnerPunch = partnerPunches(partnerView.data)[0];
    assertPartnerLocation(partnerPunch.clockInLocation, { status: "captured", ...OFF_SITE });
    assertPartnerLocation(partnerPunch.clockOutLocation, { status: "captured", ...ON_SITE });
    assert.equal(partnerPunch.clockInSite.status, "off_site");
    assert.equal(partnerPunch.clockOutSite.status, "on_site");
    assert.match(partnerPunch.clockInSite.badge, /^Off-site · /);
    assert.match(partnerPunch.clockOutSite.badge, /^On-site · /);
    assert.equal(partnerView.text.includes("accuracy"), false);
    assert.equal(partnerView.text.includes("mapUrl"), false);
    assert.equal(partnerView.text.includes("Other Worker"), false);
    assert.equal(partnerView.text.includes(String(OTHER_SITE.latitude)), false);

    const partnerDash = await request(base, "/api/portal/dashboard", { token: partnerLogin.data.token });
    assert.equal(partnerDash.response.status, 200);
    assert.equal(partnerDash.text.includes("latitude"), false);
    assert.equal(partnerDash.text.includes("longitude"), false);
    assert.equal(partnerDash.text.includes(String(OFF_SITE.latitude)), false);

    const stolen = await request(base, `/api/portal/workers/${world.outsider.id}`, {
      token: partnerLogin.data.token,
    });
    assert.equal(stolen.response.status, 404);
    assert.equal(stolen.text.includes("Other Worker"), false);
    assert.equal(stolen.text.includes(String(OTHER_SITE.latitude)), false);

    const otherPartner = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "other.portal", pin: "246810" },
    });
    const cross = await request(base, `/api/portal/workers/${world.worker.id}`, {
      token: otherPartner.data.token,
    });
    assert.equal(cross.response.status, 404);
    assert.equal(cross.text.includes("Ana HVAC"), false);
    assert.equal(cross.text.includes(String(OFF_SITE.latitude)), false);

    const otherView = await request(base, `/api/portal/workers/${world.outsider.id}`, {
      token: otherPartner.data.token,
    });
    assert.equal(otherView.response.status, 200);
    const otherPunch = partnerPunches(otherView.data)[0];
    assert.equal(otherPunch.clockInSite.status, "on_site");
    assert.equal(otherView.text.includes("Ana HVAC"), false);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.portal", foreman: "Test Foreman", pin: "222333" },
    });
    const foremanOwn = await request(base, `/api/portal/workers/${world.worker.id}`, {
      token: foremanLogin.data.token,
    });
    assert.equal(foremanOwn.response.status, 200);
    const foremanPunch = partnerPunches(foremanOwn.data)[0];
    assert.equal(foremanPunch.clockInSite.status, "off_site");
    assert.equal(foremanPunch.clockOutSite.status, "on_site");
    assertPartnerLocation(foremanPunch.clockInLocation, { status: "captured", ...OFF_SITE });

    const foremanOtherCrew = await request(base, `/api/portal/workers/${world.mate.id}`, {
      token: foremanLogin.data.token,
    });
    assert.equal(foremanOtherCrew.response.status, 404);
    assert.equal(foremanOtherCrew.text.includes("Ben Metal"), false);

    const otherForeman = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "north.portal", foreman: "Other Foreman", pin: "333444" },
    });
    const mateView = await request(base, `/api/portal/workers/${world.mate.id}`, {
      token: otherForeman.data.token,
    });
    assert.equal(mateView.response.status, 200);
    const matePunch = partnerPunches(mateView.data)[0];
    assert.equal(matePunch.clockInSite.status, "on_site");
    assert.equal(matePunch.clockOutLocation.status, "no_location");
    const hiddenFromMateForeman = await request(base, `/api/portal/workers/${world.worker.id}`, {
      token: otherForeman.data.token,
    });
    assert.equal(hiddenFromMateForeman.response.status, 404);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminWeek = await request(base, "/api/admin/week", { token: adminLogin.data.token });
    assert.equal(adminWeek.response.status, 200);
    const ana = adminWeek.data.employees.find((person) => person.name === "Ana HVAC");
    assert.equal(ana.projects[0].punches[0].clockInLocation.latitude, OFF_SITE.latitude);
    assert.equal(ana.projects[0].punches[0].clockInSite.status, "off_site");
    assert.equal(ana.projects[0].punches[0].clockOutSite.status, "on_site");
    const live = await request(base, "/api/admin/out?scope=all", { token: adminLogin.data.token });
    assert.equal(live.response.status, 200);

    const partnerAdminWeek = await request(base, "/api/admin/week", { token: partnerLogin.data.token });
    assert.equal(partnerAdminWeek.response.status, 401);
    const partnerCrewWeek = await request(base, "/api/week", { token: partnerLogin.data.token });
    assert.equal(partnerCrewWeek.response.status, 401);
  } finally {
    await harness.close();
  }
});
