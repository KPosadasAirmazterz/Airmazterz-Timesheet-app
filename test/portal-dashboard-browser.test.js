process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createEmployee, createProject } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { setCompanyPortal } from "../server/portal.js";
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

test("partner login lands on the dashboard with site, trade, and bill rate", { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-dash-ui-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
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
  const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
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
  assignProject(db, site.id, company.id, "test");
  db.prepare("UPDATE companies SET bill_rate = 60 WHERE id = ?").run(company.id);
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
    "Test Foreman",
    company.id,
    pipe.id,
  );
  const monday = weekStartMonday(weekEndingForInstant(new Date()));
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), pipe.id, site.id, `${monday}T15:00:00.000Z`, `${monday}T23:00:00.000Z`, 8);
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status, in_lat, in_lng, in_address
     ) VALUES (?, ?, ?, ?, NULL, NULL, 'captured', NULL, 32.7766, -96.7970, ?)`,
  ).run(crypto.randomUUID(), hvac.id, site.id, new Date().toISOString(), "2500 Commerce St, Dallas, TX");
  db.prepare("UPDATE projects SET site_address = ? WHERE id = ?").run("2500 Commerce St, Dallas, TX", site.id);
  await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");

  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const workerLogin = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "carla.pipe", pin: "246812" }),
  }).then((response) => response.json());
  const submitted = await fetch(`${base}/api/timesheets`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${workerLogin.token}` },
    body: JSON.stringify({}),
  });
  assert.equal(submitted.status, 201);

  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`${base}/`);
    await page.locator("#tab-company").click();
    await page.locator("#company-login-username").fill("zz.demo");
    await page.locator("#company-login-pin").fill("135790");
    await page.locator("#company-login-submit").click();
    await page.waitForURL("**/portal");
    await page.locator("#app-view").waitFor({ state: "visible" });
    assert.equal(await page.locator("#change-pin-card").isHidden(), true);
    assert.match(await page.locator("h1").nth(1).textContent(), /Partner Dashboard/);
    const dash = await page.locator("#partner-dashboard").textContent();
    assert.match(dash, /Who's on site/);
    assert.match(dash, /Ana HVAC/);
    assert.match(dash, /2500 Commerce St, Dallas, TX/);
    assert.equal(dash.includes("32.7766"), false);
    assert.equal(dash.includes("-96.7970"), false);
    assert.equal(dash.includes("100 Main St"), false);
    assert.match(dash, /Commercial HVAC/);
    assert.match(dash, /Sheet Metal/);
    assert.match(dash, /Pipefitting/);
    assert.equal(dash.includes("$60.00"), false);
    assert.equal(dash.includes("$65.00"), false);
    assert.equal(dash.includes("Bill rate"), false);
    assert.equal(dash.includes("22.5"), false);
    assert.equal(dash.includes("18.75"), false);
    assert.equal(dash.includes("Pay rate"), false);
    assert.match(await page.locator("#queue").textContent(), /Carla Pipe/);

    await page.locator("#change-pin").click();
    await page.locator("#change-pin-card").waitFor({ state: "visible" });
    await page.locator("#change-pin-cancel").click();
    await page.locator("#change-pin-card").waitFor({ state: "hidden" });

    await page.locator(".sheet-pin").fill("135790");
    await page.locator("[data-approve]").click();
    await page.getByText(/Approved by/).waitFor();

    const bodyText = await page.locator("body").textContent();
    assert.equal(bodyText.includes("22.50"), false);
    assert.equal(bodyText.includes("$22.50"), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
