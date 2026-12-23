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
import { addCompanyForeman, setCompanyPortal } from "../server/portal.js";
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";

function insertClosedPunch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), employeeId, projectId, clockIn, clockOut, hours);
}

async function seed({ withSheet }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-pin-ui-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const admin = await createEmployee(db, {
    username: "office.admin",
    name: "Office Admin",
    pin: "correct-horse",
    role: "admin",
  });
  const worker = await createEmployee(db, { username: "crew.one", name: "Test Worker One", pin: "246810" });
  const project = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
  const company = createCompany(db, { name: "ZZ Demo Mechanical", ownerId: admin.id }, "test");
  assignProject(db, project.id, company.id, "test");
  db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
    project.id,
    "Test Foreman",
    worker.id,
  );
  if (withSheet) {
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    insertClosedPunch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T23:00:00.000Z`,
      hours: 8,
    });
  }
  await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");
  await addCompanyForeman(db, company.id, { name: "Test Foreman", pin: "222333" }, "test");
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  if (withSheet) {
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "crew.one", pin: "246810" }),
    }).then((response) => response.json());
    const submitted = await fetch(`${base}/api/timesheets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${login.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(submitted.status, 201);
  }
  return {
    db,
    base,
    async close() {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function assertQueueFront(page) {
  await page.locator("#app-view").waitFor({ state: "visible" });
  assert.equal(await page.locator("#change-pin-card").isHidden(), true);
  assert.equal(await page.locator("#change-pin").isVisible(), true);
  assert.equal(await page.locator("#pin-changed-banner").isHidden(), true);
  const dashboardBox = await page.locator("#partner-dashboard").boundingBox();
  const headerBox = await page.locator(".topbar").boundingBox();
  assert.ok(dashboardBox && headerBox, "dashboard and header should be on screen");
  assert.ok(dashboardBox.y >= headerBox.y + headerBox.height - 1, "dashboard should sit below the header");
  assert.equal(await page.locator("#partner-dashboard").isVisible(), true);
  assert.equal(await page.locator("#queue-heading").isVisible(), true);
}

test("partner Change PIN stays behind the header and returns to the queue", { timeout: 120_000 }, async () => {
  const harness = await seed({ withSheet: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`${harness.base}/`);
    await page.locator("#tab-company").click();
    await page.locator("#company-login-username").fill("zz.demo");
    await page.locator("#company-login-pin").fill("135790");
    await page.locator("#company-login-submit").click();
    await page.waitForURL("**/portal");
    await assertQueueFront(page);
    assert.match(await page.locator("#partner-dashboard").textContent(), /Who's on site/);
    assert.match(await page.locator("#queue").textContent(), /Test Worker One/);
    assert.equal(await page.locator("#login-view").isHidden(), true);
    assert.equal(await page.locator("#change-pin-card").isHidden(), true);

    await page.locator("#logout").click();
    await page.locator("#login-view").waitFor({ state: "visible" });
    assert.equal(await page.locator("#change-pin-card").isHidden(), true);

    await page.goto(`${harness.base}/portal`);
    await page.locator("#login-username").fill("zz.demo");
    await page.locator("#login-foreman").fill("Test Foreman");
    await page.locator("#login-pin").fill("222333");
    await page.locator("#login-submit").click();
    await assertQueueFront(page);
    assert.match(await page.locator("#session-name").textContent(), /Test Foreman/);
    await page.locator("#logout").click();
    await page.locator("#login-view").waitFor({ state: "visible" });

    await page.locator("#login-username").fill("zz.demo");
    await page.locator("#login-foreman").fill("");
    await page.locator("#login-pin").fill("135790");
    await page.locator("#login-submit").click();
    await assertQueueFront(page);

    await page.locator("#change-pin").click();
    await page.locator("#change-pin-card").waitFor({ state: "visible" });
    assert.equal(await page.locator("#change-pin").getAttribute("aria-expanded"), "true");
    await page.locator("#change-pin-cancel").click();
    await page.locator("#change-pin-card").waitFor({ state: "hidden" });
    await assertQueueFront(page);

    await page.locator("#change-pin").click();
    await page.locator("#current-pin").fill("135790");
    await page.locator("#new-pin").fill("135791");
    await page.locator("#repeat-pin").fill("246813");
    await page.locator("#change-pin-submit").click();
    await page.locator("#change-pin-error").waitFor({ state: "visible" });
    assert.match(await page.locator("#change-pin-error").textContent(), /do not match/);
    assert.equal(await page.locator("#change-pin-card").isHidden(), false);

    await page.locator("#current-pin").fill("135790");
    await page.locator("#new-pin").fill("482916");
    await page.locator("#repeat-pin").fill("482916");
    await page.locator("#change-pin-submit").click();
    await page.locator("#pin-changed-banner").waitFor({ state: "visible" });
    assert.equal(await page.locator("#change-pin-card").isHidden(), true);
    assert.equal(await page.locator("#pin-changed-banner").textContent(), "PIN changed.");
    assert.match(await page.locator("#queue").textContent(), /Test Worker One/);

    await page.locator(".sheet-pin").fill("482916");
    await page.locator("[data-approve]").click();
    await page.getByText(/Approved by/).waitFor();
    assert.match(await page.locator("#queue").textContent(), /Approved by/);

    await page.locator("#logout").click();
    await page.locator("#login-view").waitFor({ state: "visible" });
    await page.locator("#login-username").fill("zz.demo");
    await page.locator("#login-foreman").fill("");
    await page.locator("#login-pin").fill("482916");
    await page.locator("#login-submit").click();
    await page.locator("#app-view").waitFor({ state: "visible" });
    assert.equal(await page.locator("#change-pin-card").isHidden(), true);
    assert.equal(await page.locator("#pin-changed-banner").isHidden(), true);

    await page.getByRole("button", { name: "Español" }).click();
    assert.equal(await page.locator("#change-pin").textContent(), "Cambiar PIN");
    await page.locator("#app-view [data-theme-select]").selectOption("dark");
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await harness.close();
  }
});

test("an empty partner queue is the first card after login", { timeout: 60_000 }, async () => {
  const harness = await seed({ withSheet: false });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`${harness.base}/portal`);
    await page.locator("#login-username").fill("zz.demo");
    await page.locator("#login-pin").fill("135790");
    await page.locator("#login-submit").click();
    await assertQueueFront(page);
    assert.equal(await page.locator("#queue-empty").isVisible(), true);
    assert.match(await page.locator("#queue-empty").textContent(), /No timesheets are waiting/);
    await page.locator("#change-pin").click();
    await page.keyboard.press("Escape");
    await page.locator("#change-pin-card").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#queue-empty").isVisible(), true);
  } finally {
    await browser.close();
    await harness.close();
  }
});
