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

async function seed(db) {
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
  const site = createProject(db, { name: "ZZ Demo Yard", ownerId: admin.id });
  const company = createCompany(
    db,
    { name: "ZZ Demo Mechanical", ownerId: admin.id, address: "100 Main St", city: "Dallas" },
    "test",
  );
  assignProject(db, site.id, company.id, "test");
  db.prepare("UPDATE employees SET trade = ?, assigned_project_id = ?, assigned_foreman = ?, company_id = ?, phone = ? WHERE id = ?").run(
    "Commercial HVAC",
    site.id,
    "Test Foreman",
    company.id,
    "214-555-0100",
    hvac.id,
  );
  db.prepare("UPDATE projects SET site_address = ? WHERE id = ?").run("2500 Commerce St, Dallas, TX", site.id);
  const monday = weekStartMonday(weekEndingForInstant(new Date()));
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(crypto.randomUUID(), hvac.id, site.id, `${monday}T15:00:00.000Z`, `${monday}T23:00:00.000Z`, 8);
  await setCompanyPortal(db, company.id, { username: "zz.demo", pin: "135790", active: true }, "test");
}

async function loginPartner(page, base) {
  await page.goto(`${base}/portal`);
  await page.locator("#login-username").fill("zz.demo");
  await page.locator("#login-pin").fill("135790");
  await page.locator("#login-submit").click();
  await page.locator("#app-view").waitFor({ state: "visible" });
}

async function assertClosed(page) {
  const row = page.locator(".worker-row").first();
  await row.waitFor();
  assert.equal(await row.locator(".worker-drop").isHidden(), true);
  assert.equal(await row.locator(".row-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(await row.locator(".row-toggle path").getAttribute("d"), "M6 9l6 6 6-6");
  const box = await row.locator(".row-toggle").boundingBox();
  const head = await row.locator(".worker-row-head").boundingBox();
  assert.ok(box && head);
  assert.ok(box.x + box.width <= head.x + head.width + 1);
  assert.ok(box.y <= head.y + 8);
}

async function openAndAssert(page) {
  const row = page.locator(".worker-row").first();
  await row.locator(".name-link").click();
  await row.locator(".worker-drop").waitFor({ state: "visible" });
  await row.getByText("Hours this week").waitFor();
  assert.equal(await row.locator(".row-toggle").getAttribute("aria-expanded"), "true");
  assert.equal(await row.locator(".row-toggle path").getAttribute("d"), "M6 15l6-6 6 6");
  const closedBox = await row.locator(".row-toggle").boundingBox();
  const closedSvg = await row.locator(".row-toggle svg").boundingBox();
  assert.ok(closedBox && closedSvg);
  assert.equal(Math.round(closedSvg.width), 22);
  assert.equal(Math.round(closedSvg.height), 22);
  const drop = await row.locator(".worker-drop").textContent();
  assert.match(drop, /Commercial HVAC/);
  assert.equal(drop.includes("Job site"), false);
  assert.equal(drop.includes("ZZ Demo Yard"), false);
  assert.match(drop, /214-555-0100/);
  assert.match(drop, /Hours this week/);
  assert.match(drop, /8/);
  assert.match(drop, /AM|PM/);
  assert.match(drop, /–/);
  assert.equal(drop.includes("22.5"), false);
  await row.locator(".row-toggle").click();
  await row.locator(".worker-drop").waitFor({ state: "hidden" });
  assert.equal(await row.locator(".row-toggle").getAttribute("aria-expanded"), "false");
}

test("partner roster rows expand and collapse with the name or the arrow", { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-portal-quick-ui-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  await seed(db);
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const phoneErrors = [];
    phone.on("pageerror", (error) => phoneErrors.push(String(error)));
    await loginPartner(phone, base);
    await assertClosed(phone);
    await openAndAssert(phone);
    assert.deepEqual(phoneErrors, []);

    const desk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const deskErrors = [];
    desk.on("pageerror", (error) => deskErrors.push(String(error)));
    await loginPartner(desk, base);
    await assertClosed(desk);
    await desk.locator(".worker-row").first().locator(".row-toggle").click();
    await desk.locator(".worker-row").first().locator(".worker-drop").waitFor({ state: "visible" });
    await desk.getByText("Hours this week").waitFor();
    const deskDrop = await desk.locator(".worker-row").first().locator(".worker-drop").textContent();
    assert.equal(deskDrop.includes("Job site"), false);
    assert.equal(deskDrop.includes("ZZ Demo Yard"), false);
    assert.match(deskDrop, /AM|PM/);
    assert.equal((await desk.locator("body").textContent()).includes("Pay rate"), false);
    assert.deepEqual(deskErrors, []);
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
