import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";

async function buttonBox(page, selector) {
  return page.locator(selector).evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      text: el.textContent.trim(),
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: rect.height,
      vh: window.innerHeight,
      vw: window.innerWidth,
    };
  });
}

async function openAdminTab(page, selector) {
  const menu = page.locator("#admin-menu-open");
  if (await menu.isVisible()) {
    await menu.click();
    await page.locator("#admin-nav.open").waitFor();
  }
  const tab = page.locator(selector);
  if (!(await tab.isVisible())) {
    const settings = page.locator("#nav-settings");
    if (await settings.isVisible()) await settings.click();
    const logs = page.locator("#nav-logs");
    if (await logs.isVisible()) await logs.click();
  }
  await tab.click();
}

function assertOnScreen(box, label) {
  assert.equal(box.text, label);
  assert.ok(box.width > 40 && box.height > 30, `${label} has no size`);
  assert.ok(box.top >= 0 && box.left >= 0, `${label} starts off screen`);
  assert.ok(box.bottom <= box.vh + 1, `${label} is below the screen (${box.bottom} > ${box.vh})`);
  assert.ok(box.right <= box.vw + 1, `${label} is past the right edge`);
}

async function scrollToHeading(page, text) {
  await page.evaluate((heading) => {
    const el = [...document.querySelectorAll("h2, h3")].find((node) => node.textContent.trim() === heading);
    if (!el) throw new Error(`Missing heading ${heading}`);
    const top = el.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, top - 8));
  }, text);
}

test("admin can see and use Add worker and Add foreman on a phone and a desktop", { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-add-person-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const admin = await createEmployee(db, {
    username: "fake.admin",
    name: "Fake Admin",
    pin: "correct-horse",
    role: "superadmin",
  });
  createCompany(db, { name: "Fake North", ownerId: admin.id, city: "Dallas" }, "test");
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 360, height: 700 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`${base}/admin`);
    await page.locator("#admin-username").fill("fake.admin");
    await page.locator("#admin-password").fill("correct-horse");
    await page.locator("#admin-login-submit").click();
    await page.locator("#who").waitFor();

    await openAdminTab(page, "#tab-roster");
    await page.locator("#roster-add").click();
    await page.locator("#create-worker button[type=submit]").waitFor();
    await scrollToHeading(page, "Add employee");
    await page.locator("#create-worker button[type=submit]").scrollIntoViewIfNeeded();
    assertOnScreen(await buttonBox(page, "#create-worker button[type=submit]"), "Add employee");

    await page.setViewportSize({ width: 1280, height: 800 });
    await scrollToHeading(page, "Add employee");
    await page.locator("#create-worker button[type=submit]").scrollIntoViewIfNeeded();
    assertOnScreen(await buttonBox(page, "#create-worker button[type=submit]"), "Add employee");

    await page.setViewportSize({ width: 360, height: 700 });
    await page.locator("#create-worker [name=name]").fill("Fake Worker");
    await page.locator("#create-worker [name=username]").fill("fake.worker");
    await page.locator("#create-worker [name=companyId]").selectOption({ label: "Fake North" });
    await page.locator("#create-worker [name=hourlyRate]").fill("22.50");
    const pin = await page.locator("#create-worker [name=pin]").inputValue();
    assert.match(pin, /^\d{6,8}$/);
    await page.locator("#create-worker button[type=submit]").click();
    await page.getByRole("button", { name: "Fake Worker" }).waitFor();

    await openAdminTab(page, "#tab-companies");
    await page.locator("[data-add-foreman]").waitFor();
    await scrollToHeading(page, "Foremen");
    assertOnScreen(await buttonBox(page, "[data-add-foreman]"), "Add foreman");

    await page.setViewportSize({ width: 1280, height: 800 });
    await scrollToHeading(page, "Foremen");
    assertOnScreen(await buttonBox(page, "[data-add-foreman]"), "Add foreman");

    await page.locator(".foreman-name-input").fill("Fake Foreman");
    const foremanPin = await page.locator(".foreman-pin").inputValue();
    assert.match(foremanPin, /^\d{6,8}$/);
    await page.locator("[data-add-foreman]").click();
    await page.locator(".foreman-row").filter({ hasText: "Fake Foreman" }).waitFor();

    await openAdminTab(page, "#tab-roster");
    await page.getByRole("button", { name: "Fake Worker" }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
