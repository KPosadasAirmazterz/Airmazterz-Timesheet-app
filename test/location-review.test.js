import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { punchMapUrl } from "../public/admin.js";

const LOCATION_KEYS = ["accuracy", "capturedAt", "latitude", "longitude", "reason", "status"];

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-loc-"));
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

async function request(base, urlPath, { method = "GET", token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(base + urlPath, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function assertLocation(location, expected) {
  assert.deepEqual(Object.keys(location).sort(), LOCATION_KEYS);
  assert.equal(location.status, expected.status);
  assert.equal(location.reason, expected.reason);
  assert.equal(location.latitude, expected.latitude);
  assert.equal(location.longitude, expected.longitude);
  assert.equal(location.accuracy, expected.accuracy);
  assert.equal(location.capturedAt, expected.capturedAt);
}

function assertNoExtraCoordinates(payload, label) {
  const text = JSON.stringify(payload);
  for (const needle of [
    "latitude",
    "longitude",
    "mapUrl",
    "clockInLocation",
    "clockOutLocation",
    "in_lat",
    "out_lat",
    "32.7767",
    "-96.797",
    "41.8781",
    "-87.6298",
    "12.4",
    "accuracy",
  ]) {
    assert.equal(text.includes(needle), false, `${label} exposed ${needle}`);
  }
}

test("map links use latitude and longitude in that order", () => {
  assert.equal(punchMapUrl(32.7767, -96.797), "https://www.google.com/maps?q=32.7767,-96.797");
  assert.equal(punchMapUrl(0, 0), "https://www.google.com/maps?q=0,0");
});

test("clock in and clock out store locations, and only the admin week returns both", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Crew One", pin: "246810" });
    const other = await createEmployee(db, { username: "crew.two", name: "Crew Two", pin: "135790" });
    const project = createProject(db, { name: "North Yard" });
    const company = createCompany(db, { name: "North Co", ownerId: admin.id }, "test");
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Alex Foreman",
      worker.id,
    );
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "Alex Foreman",
      other.id,
    );

    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    assert.equal(workerLogin.response.status, 200);
    const workerToken = workerLogin.data.token;
    assertNoExtraCoordinates(workerLogin.data, "crew login");

    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token: workerToken,
      body: {
        action: "in",
        location: {
          status: "captured",
          latitude: 32.7767,
          longitude: -96.797,
          accuracy: 12.4,
          capturedAt: "2026-12-12T15:00:00.000Z",
        },
      },
    });
    assert.equal(clockIn.response.status, 200);
    const punchId = clockIn.data.punch.id;
    assertLocation(clockIn.data.punch.clockInLocation, {
      status: "captured",
      reason: null,
      latitude: 32.7767,
      longitude: -96.797,
      accuracy: 12.4,
      capturedAt: "2026-12-12T15:00:00.000Z",
    });
    assert.equal(clockIn.data.punch.clockOutLocation, null);
    const storedIn = db
      .prepare(
        `SELECT in_status, in_lat, in_lng, in_accuracy, in_captured_at,
                out_status, out_lat, out_lng, out_accuracy
         FROM punches WHERE id = ?`,
      )
      .get(punchId);
    assert.equal(storedIn.in_status, "captured");
    assert.equal(storedIn.in_lat, 32.7767);
    assert.equal(storedIn.in_lng, -96.797);
    assert.equal(storedIn.in_accuracy, 12.4);
    assert.equal(storedIn.in_captured_at, "2026-12-12T15:00:00.000Z");
    assert.equal(storedIn.out_status, null);
    assert.equal(storedIn.out_lat, null);
    assert.equal(storedIn.out_lng, null);

    const clockOut = await request(base, "/api/clock", {
      method: "POST",
      token: workerToken,
      body: {
        action: "out",
        location: {
          status: "captured",
          latitude: 32.78,
          longitude: -96.8,
          accuracy: 8,
          capturedAt: "2026-12-12T23:00:00.000Z",
        },
      },
    });
    assert.equal(clockOut.response.status, 200);
    assert.equal(clockOut.data.punch.id, punchId);
    assertLocation(clockOut.data.punch.clockInLocation, {
      status: "captured",
      reason: null,
      latitude: 32.7767,
      longitude: -96.797,
      accuracy: 12.4,
      capturedAt: "2026-12-12T15:00:00.000Z",
    });
    assertLocation(clockOut.data.punch.clockOutLocation, {
      status: "captured",
      reason: null,
      latitude: 32.78,
      longitude: -96.8,
      accuracy: 8,
      capturedAt: "2026-12-12T23:00:00.000Z",
    });
    assert.equal(JSON.stringify(clockOut.data).includes("mapUrl"), false);
    const storedOut = db
      .prepare(
        `SELECT in_lat, in_lng, in_accuracy, out_status, out_lat, out_lng, out_accuracy, out_captured_at
         FROM punches WHERE id = ?`,
      )
      .get(punchId);
    assert.equal(storedOut.in_lat, 32.7767);
    assert.equal(storedOut.in_lng, -96.797);
    assert.equal(storedOut.in_accuracy, 12.4);
    assert.equal(storedOut.out_status, "captured");
    assert.equal(storedOut.out_lat, 32.78);
    assert.equal(storedOut.out_lng, -96.8);
    assert.equal(storedOut.out_accuracy, 8);
    assert.equal(storedOut.out_captured_at, "2026-12-12T23:00:00.000Z");

    const otherLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.two", pin: "135790" },
    });
    const otherToken = otherLogin.data.token;
    const otherIn = await request(base, "/api/clock", {
      method: "POST",
      token: otherToken,
      body: {
        action: "in",
        location: {
          status: "captured",
          latitude: 41.8781,
          longitude: -87.6298,
          accuracy: 25,
          capturedAt: "2026-12-12T16:00:00.000Z",
        },
      },
    });
    assert.equal(otherIn.response.status, 200);
    const otherOut = await request(base, "/api/clock", {
      method: "POST",
      token: otherToken,
      body: { action: "out", location: { status: "no_location", reason: "GPS permission was denied." } },
    });
    assert.equal(otherOut.response.status, 200);
    assert.equal(otherOut.data.punch.clockOutLocation.status, "no_location");
    assert.equal(otherOut.data.punch.clockOutLocation.latitude, null);
    const otherRow = db
      .prepare("SELECT in_lat, in_lng, out_status, out_lat, out_reason FROM punches WHERE id = ?")
      .get(otherIn.data.punch.id);
    assert.equal(otherRow.in_lat, 41.8781);
    assert.equal(otherRow.in_lng, -87.6298);
    assert.equal(otherRow.out_status, "no_location");
    assert.equal(otherRow.out_lat, null);
    assert.equal(otherRow.out_reason, "GPS permission was denied.");

    const crewWeek = await request(base, "/api/week", { token: workerToken });
    assert.equal(crewWeek.response.status, 200);
    assert.equal(crewWeek.data.punches.length, 1);
    assertLocation(crewWeek.data.punches[0].clockInLocation, {
      status: "captured",
      reason: null,
      latitude: 32.7767,
      longitude: -96.797,
      accuracy: 12.4,
      capturedAt: "2026-12-12T15:00:00.000Z",
    });
    assertLocation(crewWeek.data.punches[0].clockOutLocation, {
      status: "captured",
      reason: null,
      latitude: 32.78,
      longitude: -96.8,
      accuracy: 8,
      capturedAt: "2026-12-12T23:00:00.000Z",
    });
    const crewText = JSON.stringify(crewWeek.data);
    assert.equal(crewText.includes("mapUrl"), false);
    assert.equal(crewText.includes("41.8781"), false);
    assert.equal(crewText.includes("-87.6298"), false);
    assert.equal(crewText.includes("Crew Two"), false);
    assert.equal(crewText.includes("GPS permission was denied."), false);

    const otherWeek = await request(base, "/api/week", { token: otherToken });
    assert.equal(otherWeek.data.punches.length, 1);
    assert.equal(otherWeek.data.punches[0].clockInLocation.latitude, 41.8781);
    assert.equal(otherWeek.data.punches[0].clockOutLocation.status, "no_location");
    assert.equal(otherWeek.data.punches[0].clockOutLocation.latitude, null);
    const otherText = JSON.stringify(otherWeek.data);
    assert.equal(otherText.includes("mapUrl"), false);
    assert.equal(otherText.includes("32.7767"), false);
    assert.equal(otherText.includes("Crew One"), false);

    const crewAdmin = await request(base, "/api/admin/week", { token: workerToken });
    assert.equal(crewAdmin.response.status, 403);
    assertNoExtraCoordinates(crewAdmin.data, "crew admin week");

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminToken = adminLogin.data.token;
    const review = await request(base, "/api/admin/week", { token: adminToken });
    assert.equal(review.response.status, 200);
    const first = review.data.employees.find((person) => person.name === "Crew One");
    const second = review.data.employees.find((person) => person.name === "Crew Two");
    const firstPunch = first.projects[0].punches[0];
    const secondPunch = second.projects[0].punches[0];
    assertLocation(firstPunch.clockInLocation, {
      status: "captured",
      reason: null,
      latitude: 32.7767,
      longitude: -96.797,
      accuracy: 12.4,
      capturedAt: "2026-12-12T15:00:00.000Z",
    });
    assertLocation(firstPunch.clockOutLocation, {
      status: "captured",
      reason: null,
      latitude: 32.78,
      longitude: -96.8,
      accuracy: 8,
      capturedAt: "2026-12-12T23:00:00.000Z",
    });
    assertLocation(secondPunch.clockInLocation, {
      status: "captured",
      reason: null,
      latitude: 41.8781,
      longitude: -87.6298,
      accuracy: 25,
      capturedAt: "2026-12-12T16:00:00.000Z",
    });
    assertLocation(secondPunch.clockOutLocation, {
      status: "no_location",
      reason: "GPS permission was denied.",
      latitude: null,
      longitude: null,
      accuracy: null,
      capturedAt: null,
    });

    db.prepare("UPDATE punches SET hours = 8 WHERE id = ?").run(punchId);
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerToken,
      body: { signature: "Crew One" },
    });
    assert.equal(submitted.response.status, 201);
    assertNoExtraCoordinates(submitted.data, "crew submit");

    const portal = await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: adminToken,
      body: { username: "yard.portal", pin: "246813", active: true },
    });
    assert.equal(portal.response.status, 200);
    assertNoExtraCoordinates(portal.data, "portal setup");

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "yard.portal", pin: "246813" },
    });
    assert.equal(companyLogin.response.status, 200);
    assertNoExtraCoordinates(companyLogin.data, "portal login");

    const queue = await request(base, "/api/portal/timesheets", { token: companyLogin.data.token });
    assert.equal(queue.response.status, 200);
    assert.equal(queue.data.timesheets.length, 1);
    assert.equal(queue.data.timesheets[0].workerName, "Crew One");
    assertNoExtraCoordinates(queue.data, "portal queue");
    assert.equal(queue.data.timesheets[0].days.some((day) => day.hours > 0), true);
    for (const day of queue.data.timesheets[0].days) {
      assert.deepEqual(Object.keys(day).sort(), ["date", "day", "hours"]);
    }
  } finally {
    await harness.close();
  }
});
