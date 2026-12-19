process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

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
import { setCompanyPortal } from "../server/portal.js";

async function assertTabsFit(page) {
  const overflow = await page.evaluate(() => {
    const tabs = document.querySelector("#entry-tabs");
    const card = document.querySelector(".login-card");
    return {
      page: document.documentElement.scrollWidth > window.innerWidth + 1,
      tabs: tabs.scrollWidth > tabs.clientWidth + 1,
      cardRight: card.getBoundingClientRect().right > window.innerWidth + 1,
    };
  });
  assert.equal(overflow.page, false, "page overflows horizontally");
  assert.equal(overflow.tabs, false, "tab bar overflows horizontally");
  assert.equal(overflow.cardRight, false, "login card is past the right edge");
  for (const id of ["#tab-existing", "#tab-new", "#tab-company", "#tab-admin"]) {
    const box = await page.locator(id).boundingBox();
    assert.ok(box && box.width > 40 && box.height >= 44, `${id} is too small to tap`);
    assert.ok(box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1, `${id} is off screen`);
  }
}

async function runViewport(browser, base, viewport, label) {
  const page = await browser.newPage({
    viewport,
    isMobile: viewport.width < 500,
    hasTouch: viewport.width < 500,
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto(`${base}/`);
    await page.locator("#entry-tabs").waitFor();
    assert.equal(await page.locator("#tab-existing").getAttribute("aria-selected"), "true");
    assert.equal(await page.locator("#panel-existing").isHidden(), false);
    await assertTabsFit(page);

    await page.locator("#login-username").fill("fake.worker");
    await page.locator("#login-pin").fill("000000");
    await page.locator("#login-submit").click();
    await page.locator("#login-error").waitFor({ state: "visible" });
    assert.match(await page.locator("#login-error").textContent(), /Invalid username or PIN/);

    await page.locator("#login-pin").fill("246810");
    await page.locator("#login-submit").click();
    await page.locator("#app-view").waitFor({ state: "visible" });
    assert.equal(await page.locator("#login-view").isHidden(), true);
    assert.equal(await page.locator("#entry-tabs").isHidden(), true);
    assert.match(await page.locator("#session-name").textContent(), /Fake Worker/);
    await page.locator("#logout").click();
    await page.locator("#login-view").waitFor({ state: "visible" });

    await page.locator("#tab-new").click();
    await page.locator("#start-application").waitFor({ state: "visible" });
    await page.locator("#start-application").click();
    await page.locator("#apply-form").waitFor();
    await page.locator("[data-next]").first().click();
    await page.locator("#step-position").waitFor({ state: "visible" });

    await page.goto(`${base}/`);
    await page.locator("#tab-company").click();
    await page.locator("#company-login-username").fill("fake.company");
    await page.locator("#company-login-pin").fill("000000");
    await page.locator("#company-login-submit").click();
    await page.locator("#company-login-error").waitFor({ state: "visible" });
    assert.match(await page.locator("#company-login-error").textContent(), /Invalid username or PIN/);
    await page.locator("#company-login-pin").fill("135792");
    await page.locator("#company-login-submit").click();
    await page.waitForURL("**/portal");
    await page.locator("#app-view").waitFor({ state: "visible" });
    assert.match(await page.locator("#session-name").textContent(), /Fake Co/);
    await page.locator("#logout").click();

    await page.goto(`${base}/`);
    await page.locator("#tab-admin").click();
    await page.locator("#admin-entry-username").fill("fake.admin");
    await page.locator("#admin-entry-password").fill("wrong-password");
    await page.locator("#admin-entry-submit").click();
    await page.locator("#admin-entry-error").waitFor({ state: "visible" });
    assert.match(await page.locator("#admin-entry-error").textContent(), /Invalid username or PIN/);
    await page.locator("#admin-entry-password").fill("correct-horse");
    await page.locator("#admin-entry-submit").click();
    await page.waitForURL("**/admin");
    await page.locator("#dash").waitFor({ state: "visible" });
    assert.match(await page.locator("#who").textContent(), /Fake Admin/);

    await page.goto(`${base}/admin`);
    assert.equal((await page.goto(`${base}/admin`)).status(), 200);
    await page.goto(`${base}/portal`);
    assert.equal(page.url().endsWith("/portal"), true);
    await page.goto(`${base}/apply`);
    await page.locator("#apply-form").waitFor();

    assert.deepEqual(errors, [], `${label} page errors`);
  } finally {
    await page.close();
  }
}

test("four entry tabs sign in on a phone and a desktop", { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-entry-browser-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const admin = await createEmployee(db, {
    username: "fake.admin",
    name: "Fake Admin",
    pin: "correct-horse",
    role: "admin",
  });
  await createEmployee(db, { username: "fake.worker", name: "Fake Worker", pin: "246810" });
  const company = createCompany(db, { name: "Fake Co", ownerId: admin.id, city: "Dallas" }, "test");
  await setCompanyPortal(db, company.id, { username: "fake.company", pin: "135792", active: true }, "test");
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    await runViewport(browser, base, { width: 390, height: 844 }, "phone");
    await runViewport(browser, base, { width: 1280, height: 800 }, "desktop");
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
