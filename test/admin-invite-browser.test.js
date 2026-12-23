process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

const OFFICE_PASS = "correct-horse";
const RESET_PASS = "brand-new-pass";
const ADDED_PASS = "another-new-pass";
const CHANGED_PASS = "changed-horse-1";

async function signIn(page, username, password) {
  await page.locator("#admin-username").waitFor();
  await page.locator("#admin-username").fill(username);
  await page.locator("#admin-password").fill(password);
  await page.locator("#admin-login-submit").click();
  await page.locator("#who").waitFor();
  await page.locator("#dash").waitFor();
  await page.locator("[role=tabpanel]:not([hidden])").waitFor();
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
  }
  await tab.click();
}

async function signOut(page) {
  const mobile = page.locator("#logout-mobile");
  if (await mobile.isVisible()) {
    await mobile.click();
    return;
  }
  await page.locator("#logout").click();
}

test("admin invite and password setup work on desktop and a phone", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });

  async function walk(viewport) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-invite-ui-"));
    const db = openDatabase(path.join(dir, "app.sqlite"));
    await createEmployee(db, { username: "office.admin", name: "Office Admin", pin: OFFICE_PASS, role: "admin" });
    await createEmployee(db, { username: "t.do", name: "T Do", pin: OFFICE_PASS, role: "admin" });
    const app = createApp(db, { trustProxy: true });
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const page = await browser.newPage({
      viewport,
      isMobile: viewport.width < 500,
      hasTouch: viewport.width < 500,
    });
    const errors = [];
    const failed = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !/favicon|404|410/.test(msg.text())) errors.push(msg.text());
    });
    page.on("response", (response) => {
      const url = response.url();
      if (response.status() >= 400 && !url.includes("/api/login") && !url.includes("favicon") && !url.includes("/api/admin-setup/")) {
        failed.push(`${response.status()} ${url}`);
      }
    });

    try {
      await page.goto(`${base}/admin`);
      await signIn(page, "office.admin", OFFICE_PASS);
      assert.match(await page.locator("#who").textContent(), /Office Admin/);

      await openAdminTab(page, "#tab-admins");
      await page.locator("#add-admin-form").waitFor();
      assert.match(await page.locator("#panel-admins").innerText(), /T Do/);
      assert.match(await page.locator("#panel-admins").innerText(), /t\.do/);
      assert.match(await page.locator("#panel-admins").innerText(), /Active/);

      const tdoCard = page.locator("[data-admin-id]").filter({ hasText: "t.do" });
      await tdoCard.getByRole("button", { name: "Create set-password link" }).click();
      await page.locator("#invite-result").filter({ hasText: "t.do" }).waitFor();
      const resetUrl = await page.locator("#invite-link").inputValue();
      assert.match(resetUrl, /\/admin\/setup\//);
      assert.match(await page.locator("#invite-result").innerText(), /72 hours/);
      await page.locator("#copy-invite-link").click();

      const setup = await browser.newPage({
        viewport,
        isMobile: viewport.width < 500,
        hasTouch: viewport.width < 500,
      });
      setup.on("pageerror", (error) => errors.push(String(error)));
      setup.on("console", (msg) => {
        if (msg.type() === "error" && !/favicon|404|410/.test(msg.text())) errors.push(msg.text());
      });
      await setup.goto(resetUrl);
      await setup.locator("#setup-form").waitFor();
      assert.match(await setup.locator("#setup-who").textContent(), /T Do/);
      assert.match(await setup.locator("#setup-who").textContent(), /t\.do/);
      await setup.locator("#setup-password").fill(RESET_PASS);
      await setup.locator("#setup-confirm").fill(RESET_PASS);
      await setup.locator("#setup-submit").click();
      await setup.locator("#setup-success").waitFor();
      await setup.locator("#go-admin-signin").waitFor();

      await setup.goto(resetUrl);
      await setup.locator("#setup-error").waitFor();
      assert.match(await setup.locator("#setup-error").textContent(), /already used|not valid|expired/i);
      await setup.close();

      await signOut(page);
      await signIn(page, "t.do", RESET_PASS);
      assert.match(await page.locator("#who").textContent(), /T Do/);
      await signOut(page);

      await signIn(page, "office.admin", OFFICE_PASS);
      await openAdminTab(page, "#tab-admins");
      await page.locator("#panel-admins").waitFor();
      await page.locator("#add-admin-form").waitFor();
      await page.locator("[data-admin-id]").first().waitFor();
      await page.locator("#add-admin-form [name=name]").fill("Pat Admin");
      await page.locator("#add-admin-form [name=username]").fill("Pat.Admin");
      if ((await page.locator("#add-admin-form [name=username]").inputValue()) !== "Pat.Admin") {
        await page.locator("#add-admin-form [name=name]").fill("Pat Admin");
        await page.locator("#add-admin-form [name=username]").fill("Pat.Admin");
      }
      assert.equal(await page.locator("#add-admin-form [name=username]").inputValue(), "Pat.Admin");
      const created = page.waitForResponse(
        (response) => response.url().endsWith("/api/admin/admins") && response.request().method() === "POST",
      );
      await page.locator("#add-admin-form button[type=submit]").click();
      assert.equal((await created).status(), 201);
      await page.locator("#invite-result").filter({ hasText: "pat.admin" }).waitFor();
      const addUrl = await page.locator("#invite-link").inputValue();
      assert.match(await page.locator("#panel-admins").innerText(), /pat\.admin/);
      assert.notEqual(addUrl, resetUrl);

      const added = await browser.newPage({
        viewport,
        isMobile: viewport.width < 500,
        hasTouch: viewport.width < 500,
      });
      added.on("pageerror", (error) => errors.push(String(error)));
      added.on("console", (msg) => {
        if (msg.type() === "error" && !/favicon|404|410/.test(msg.text())) errors.push(msg.text());
      });
      await added.goto(addUrl);
      await added.locator("#setup-form").waitFor();
      assert.match(await added.locator("#setup-who").textContent(), /Pat Admin/);
      await added.locator("#setup-password").fill(ADDED_PASS);
      await added.locator("#setup-confirm").fill(ADDED_PASS);
      await added.locator("#setup-submit").click();
      await added.locator("#go-admin-signin").click();
      await signIn(added, "pat.admin", ADDED_PASS);
      assert.match(await added.locator("#who").textContent(), /Pat Admin/);
      await added.close();

      await openAdminTab(page, "#tab-password");
      await page.locator("#current-password").fill(OFFICE_PASS);
      await page.locator("#new-password").fill(CHANGED_PASS);
      await page.locator("#confirm-password").fill(CHANGED_PASS);
      await page.locator("#password-submit").click();
      await page.locator("#password-success").waitFor();
      await signOut(page);
      await signIn(page, "office.admin", CHANGED_PASS);
      assert.match(await page.locator("#who").textContent(), /Office Admin/);

      assert.deepEqual(errors, []);
      assert.deepEqual(failed, []);
    } finally {
      await page.close();
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  try {
    await walk({ width: 1280, height: 800 });
    await walk({ width: 390, height: 844 });
  } finally {
    await browser.close();
  }
});
