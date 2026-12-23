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
import { setCompanyPortal } from "../server/portal.js";

async function start(reverseGeocode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-clock-gps-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, reverseGeocode ? { reverseGeocode } : {});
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
  const data = await response.json().catch(() => ({}));
  return { response, data, text: JSON.stringify(data) };
}

test("clock-in requires GPS and stores the geolocation-derived work site address", async () => {
  const harness = await start(async () => "2500 Commerce St, Dallas, TX");
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Ana HVAC", pin: "246810" });
    const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "ZZ Demo Mechanical", ownerId: admin.id, address: "100 Main St", city: "Dallas" },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?").run(
      site.id,
      "Test Foreman",
      company.id,
      worker.id,
    );
    await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");

    const login = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const missing = await request(base, "/api/clock", {
      method: "POST",
      token: login.data.token,
      body: { action: "in", location: { status: "no_location", reason: "GPS permission was denied." } },
    });
    assert.equal(missing.response.status, 400);
    assert.equal(missing.data.error, "Clock in needs a GPS location.");

    const invalid = await request(base, "/api/clock", {
      method: "POST",
      token: login.data.token,
      body: { action: "in", location: { status: "captured", latitude: 999, longitude: -96.797 } },
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.data.error, "Clock in needs a GPS location.");

    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token: login.data.token,
      body: {
        action: "in",
        location: {
          status: "captured",
          latitude: 32.7766,
          longitude: -96.797,
          accuracy: 8,
          capturedAt: new Date().toISOString(),
        },
      },
    });
    assert.equal(clockIn.response.status, 200);
    assert.equal(clockIn.data.punch.clockInAddress, "2500 Commerce St, Dallas, TX");
    const stored = db.prepare("SELECT in_address, in_lat, in_lng FROM punches WHERE id = ?").get(clockIn.data.punch.id);
    assert.equal(stored.in_address, "2500 Commerce St, Dallas, TX");
    assert.equal(db.prepare("SELECT site_address FROM projects WHERE id = ?").get(site.id).site_address, "2500 Commerce St, Dallas, TX");

    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const dash = await request(base, "/api/portal/dashboard", { token: portal.data.token });
    assert.equal(dash.response.status, 200);
    assert.equal(dash.data.sites[0].address, "2500 Commerce St, Dallas, TX");
    assert.notEqual(dash.data.sites[0].address, `${dash.data.company.address}, ${dash.data.company.city}`);
    assert.equal(dash.data.sites[0].address.includes("Main St"), false);
    assert.equal(dash.text.includes("32.7766"), false);
  } finally {
    await harness.close();
  }
});

test("a timed-out reverse geocode falls back to GPS coordinates, not the company address", async () => {
  const harness = await start(async () => {
    throw new Error("timeout");
  });
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "crew.one", name: "Ana HVAC", pin: "246810" });
    const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "ZZ Demo Mechanical", ownerId: admin.id, address: "100 Main St", city: "Dallas" },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, company_id = ? WHERE id = ?").run(site.id, company.id, worker.id);
    await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");
    const login = await request(base, "/api/login", {
      method: "POST",
      body: { username: "crew.one", pin: "246810" },
    });
    const clockIn = await request(base, "/api/clock", {
      method: "POST",
      token: login.data.token,
      body: {
        action: "in",
        location: { status: "captured", latitude: 33.0198, longitude: -96.6989, accuracy: 9, capturedAt: new Date().toISOString() },
      },
    });
    assert.equal(clockIn.response.status, 200);
    assert.equal(clockIn.data.punch.clockInAddress, "33.0198, -96.6989");
    assert.equal(clockIn.data.punch.clockInAddress.includes("Main St"), false);

    const portal = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const dash = await request(base, "/api/portal/dashboard", { token: portal.data.token });
    assert.equal(dash.response.status, 200);
    assert.equal(dash.data.sites[0].address, "");
    assert.equal(dash.text.includes("33.0198"), false);
    assert.equal(dash.text.includes("-96.6989"), false);
  } finally {
    await harness.close();
  }
});
