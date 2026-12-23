process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";

const PAY_KEY = /^(pay|payrate|pay_rate|margin|hourlyrate|hourly_rate|grossmargin|billrate|billrates)$/i;
const SECRET_TEXT = /22\.5|18\.75|Other Worker|Other Yard|payRate|hourlyRate|grossMargin|billRate/;

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-dash-"));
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

function assertNoPayLeak(value, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPayLeak(item, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    assert.equal(PAY_KEY.test(key), false, `${path}.${key}`);
    assert.equal(/lat|lng|longitude|latitude/i.test(key), false, `${path}.${key}`);
    assertNoPayLeak(child, `${path}.${key}`);
  }
}

function insertOpenPunch(db, { employeeId, projectId, clockIn, address }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status, in_lat, in_lng, in_address
     ) VALUES (?, ?, ?, ?, NULL, NULL, 'captured', NULL, 32.78, -96.8, ?)`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, address);
  db.prepare("UPDATE projects SET site_address = ? WHERE id = ?").run(address, projectId);
}

test("partner dashboard is company-scoped and never returns pay rates", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const hvac = await createEmployee(db, {
      username: "ana.hvac",
      name: "Ana HVAC",
      pin: "246810",
      hourlyRate: 22.5,
      effectiveDate: "2026-12-01",
    });
    const metal = await createEmployee(db, {
      username: "ben.metal",
      name: "Ben Metal",
      pin: "246811",
      hourlyRate: 18.75,
      effectiveDate: "2026-12-01",
    });
    const pipe = await createEmployee(db, {
      username: "carla.pipe",
      name: "Carla Pipe",
      pin: "246812",
      hourlyRate: 22.5,
      effectiveDate: "2026-12-01",
    });
    const blank = await createEmployee(db, {
      username: "diego.crew",
      name: "Diego Crew",
      pin: "246813",
      hourlyRate: 18.75,
      effectiveDate: "2026-12-01",
    });
    const other = await createEmployee(db, {
      username: "other.worker",
      name: "Other Worker",
      pin: "246814",
      hourlyRate: 22.5,
      effectiveDate: "2026-12-01",
    });
    const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
    const otherSite = createProject(db, { name: "Other Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      {
        name: "ZZ Demo Mechanical",
        ownerId: admin.id,
        address: "100 Main St",
        city: "Dallas",
        billRates: [
          { trade: "Commercial HVAC", rate: 65 },
          { trade: "Sheet Metal", rate: 62 },
          { trade: "Pipefitting", rate: 68 },
        ],
      },
      "test",
    );
    const otherCompany = createCompany(
      db,
      { name: "ZZ Other Mechanical", ownerId: admin.id, address: "9 Hidden Rd", city: "Fort Worth" },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    assignProject(db, otherSite.id, otherCompany.id, "test");
    db.prepare("UPDATE companies SET bill_rate = ? WHERE id = ?").run(60, company.id);
    db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?").run(
      "Commercial HVAC",
      site.id,
      "Test Foreman",
      company.id,
      hvac.id,
    );
    db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?").run(
      "Sheet Metal",
      site.id,
      "Test Foreman",
      company.id,
      metal.id,
    );
    db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?").run(
      "Pipefitting",
      site.id,
      "Other Foreman",
      company.id,
      pipe.id,
    );
    db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?").run(
      "",
      site.id,
      "Test Foreman",
      company.id,
      blank.id,
    );
    db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ? WHERE id = ?").run(
      "Electrical",
      otherSite.id,
      "Other Foreman",
      otherCompany.id,
      other.id,
    );
    insertOpenPunch(db, {
      employeeId: hvac.id,
      projectId: site.id,
      clockIn: "2026-12-23T14:00:00.000Z",
      address: "2500 Commerce St, Dallas, TX",
    });
    insertOpenPunch(db, {
      employeeId: metal.id,
      projectId: site.id,
      clockIn: "2026-12-23T14:15:00.000Z",
      address: "2500 Commerce St, Dallas, TX",
    });
    insertOpenPunch(db, {
      employeeId: other.id,
      projectId: otherSite.id,
      clockIn: "2026-12-23T14:05:00.000Z",
      address: "800 Hidden Site Rd, Fort Worth, TX",
    });

    await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");
    await setCompanyPortal(db, otherCompany.id, { username: "zz.other", pin: "246810", active: true }, "test");
    await addCompanyForeman(db, company.id, { name: "Test Foreman", pin: "222333" }, "test");

    const anonymous = await request(base, "/api/portal/dashboard");
    assert.equal(anonymous.response.status, 401);

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const adminDash = await request(base, "/api/portal/dashboard", { token: adminLogin.data.token });
    assert.equal(adminDash.response.status, 403);

    const crewLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "ana.hvac", pin: "246810" },
    });
    const crewDash = await request(base, "/api/portal/dashboard", { token: crewLogin.data.token });
    assert.equal(crewDash.response.status, 403);

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    assert.equal(companyLogin.response.status, 200);
    const dash = await request(base, "/api/portal/dashboard", { token: companyLogin.data.token });
    assert.equal(dash.response.status, 200);
    assert.equal(dash.data.company.name, "ZZ Demo Mechanical");
    assert.equal(dash.data.company.address, "100 Main St");
    assert.equal(dash.data.company.city, "Dallas");
    assert.equal(dash.data.onSite.length, 2);
    assert.deepEqual(
      dash.data.onSite.map((row) => row.name).sort(),
      ["Ana HVAC", "Ben Metal"],
    );
    assert.equal(dash.data.sites.length, 1);
    const card = dash.data.sites[0];
    assert.equal(card.name, "ZZ Demo Yard");
    assert.equal(card.address, "2500 Commerce St, Dallas, TX");
    assert.notEqual(card.address, "100 Main St, Dallas");
    assert.equal(dash.text.includes("100 Main St, Dallas"), false);
    assert.equal(Object.hasOwn(card, "billRate"), false);
    assert.equal(Object.hasOwn(card, "billRates"), false);
    assert.equal(dash.text.includes("billRate"), false);
    assert.equal(dash.text.includes("billRates"), false);
    const adminCompanies = await request(base, "/api/admin/companies?scope=all", { token: adminLogin.data.token });
    assert.equal(adminCompanies.response.status, 200);
    const adminCompany = adminCompanies.data.companies.find((row) => row.name === "ZZ Demo Mechanical");
    assert.ok(adminCompany);
    assert.deepEqual(
      (adminCompany.billRates || []).map((row) => `${row.trade}:${row.rate}`),
      ["Commercial HVAC:65", "Sheet Metal:62", "Pipefitting:68"],
    );
    const trades = Object.fromEntries(card.trades.map((group) => [group.trade, group.workers.map((worker) => worker.name)]));
    assert.deepEqual(trades["Commercial HVAC"], ["Ana HVAC"]);
    assert.deepEqual(trades["Sheet Metal"], ["Ben Metal"]);
    assert.deepEqual(trades.Pipefitting, ["Carla Pipe"]);
    assert.deepEqual(trades.Unspecified, ["Diego Crew"]);
    assert.equal(card.trades.find((group) => group.trade === "Commercial HVAC").workers[0].onSite, true);
    assert.equal(card.trades.find((group) => group.trade === "Pipefitting").workers[0].onSite, false);
    assertNoPayLeak(dash.data);
    assert.equal(SECRET_TEXT.test(dash.text), false);
    assert.equal(dash.text.includes("22.5"), false);
    assert.equal(dash.text.includes("18.75"), false);
    assert.equal(dash.text.includes("Other Worker"), false);
    assert.equal(dash.text.includes("Other Yard"), false);
    assert.equal(dash.text.includes("32.78"), false);

    const otherLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.other", pin: "246810" },
    });
    const otherDash = await request(base, "/api/portal/dashboard", { token: otherLogin.data.token });
    assert.equal(otherDash.response.status, 200);
    assert.equal(otherDash.data.company.name, "ZZ Other Mechanical");
    assert.equal(otherDash.text.includes("Ana HVAC"), false);
    assert.equal(otherDash.text.includes("ZZ Demo Yard"), false);
    assert.equal(otherDash.text.includes("100 Main St"), false);
    assertNoPayLeak(otherDash.data);

    const foremanLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", foreman: "Test Foreman", pin: "222333" },
    });
    const foremanDash = await request(base, "/api/portal/dashboard", { token: foremanLogin.data.token });
    assert.equal(foremanDash.response.status, 200);
    const foremanNames = foremanDash.data.sites[0].trades.flatMap((group) => group.workers.map((worker) => worker.name));
    assert.equal(foremanNames.includes("Carla Pipe"), false);
    assert.equal(foremanNames.includes("Ana HVAC"), true);
    assertNoPayLeak(foremanDash.data);
  } finally {
    await harness.close();
  }
});

test("partner dashboard hides GPS coordinates when the stored site address is only lat/lng", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "office.admin",
      name: "Office Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, {
      username: "ana.hvac",
      name: "Ana HVAC",
      pin: "246810",
    });
    const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
    const company = createCompany(
      db,
      { name: "ZZ Demo Mechanical", ownerId: admin.id, address: "100 Main St", city: "Dallas" },
      "test",
    );
    assignProject(db, site.id, company.id, "test");
    db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, company_id = ? WHERE id = ?").run(
      "Commercial HVAC",
      site.id,
      company.id,
      worker.id,
    );
    db.prepare(
      `INSERT INTO punches (
         id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status, in_lat, in_lng, in_address
       ) VALUES (?, ?, ?, ?, NULL, NULL, 'captured', NULL, 32.7766, -96.7970, ?)`,
    ).run(crypto.randomUUID(), worker.id, site.id, "2026-12-23T14:00:00.000Z", "32.7766, -96.7970");
    db.prepare("UPDATE projects SET site_address = ? WHERE id = ?").run("32.7766, -96.7970", site.id);
    await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.demo", pin: "135790" },
    });
    const dash = await request(base, "/api/portal/dashboard", { token: companyLogin.data.token });
    assert.equal(dash.response.status, 200);
    assert.equal(dash.data.sites[0].address, "");
    assert.equal(dash.text.includes("32.7766"), false);
    assert.equal(dash.text.includes("-96.7970"), false);
    assert.equal(dash.text.includes("32.78"), false);
    assertNoPayLeak(dash.data);

    db.prepare("UPDATE punches SET in_address = ? WHERE project_id = ?").run("2500 Commerce St, Dallas, TX", site.id);
    const withStreet = await request(base, "/api/portal/dashboard", { token: companyLogin.data.token });
    assert.equal(withStreet.data.sites[0].address, "2500 Commerce St, Dallas, TX");
    assert.equal(withStreet.text.includes("32.7766"), false);
  } finally {
    await harness.close();
  }
});
