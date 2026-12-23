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

async function openAdminTab(page, selector) {
  const menu = page.locator("#admin-menu-open");
  if (await menu.isVisible()) {
    await menu.click();
    await page.locator("#admin-nav.open").waitFor();
  }
  await page.locator(selector).click();
}

test("company delete asks twice and cancel leaves the company in place", { timeout: 120_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-company-delete-ui-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  await createEmployee(db, { username: "delete.admin", name: "Delete Admin", pin: "correct-horse", role: "admin" });
  const app = createApp(db, { trustProxy: true });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`${base}/admin`);
    await page.locator("#admin-username").fill("delete.admin");
    await page.locator("#admin-password").fill("correct-horse");
    await page.locator("#admin-login-submit").click();
    await page.locator("#who").waitFor();
    await openAdminTab(page, "#tab-companies");
    await page.locator("#create-company").waitFor();
    await page.locator("#create-company [name=name]").fill("ZZ Delete Co");
    await page.locator("#save-company").click();
    await page.locator("[data-company-tab]").filter({ hasText: "ZZ Delete Co" }).waitFor();
    await page.locator("[data-company-tab]").filter({ hasText: "ZZ Delete Co" }).click();
    await page.locator(".company-card .portal-username").fill("zz.delete");
    await page.locator(".company-card .portal-pin").fill("246813");
    await page.locator("[data-save-portal]").click();
    await page.getByText("Saved the company login for ZZ Delete Co.", { exact: false }).waitFor();
    await page.locator(".add-site-form [name=name]").fill("ZZ Delete Yard");
    await page.locator(".add-site-form button[type=submit]").click();
    await page.locator("[data-site-name='ZZ Delete Yard']").waitFor();
    const deleteButton = page.locator("[data-delete-company]");
    assert.equal(await deleteButton.innerText(), "Delete company");
    assert.equal(await page.locator(".company-view > :last-child").getAttribute("class"), "company-delete");
    const deleteFollowsSiteForm = await page.locator(".company-view").evaluate((view) => {
      const siteForm = view.querySelector(".add-site-form");
      const del = view.querySelector(".company-delete");
      return Boolean(siteForm && del && (siteForm.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.equal(deleteFollowsSiteForm, true);

    await deleteButton.click();
    await page.locator("#company-delete-step1").waitFor();
    assert.match(await page.locator("#company-delete-step1").innerText(), /Permanently delete ZZ Delete Co/);
    await page.locator("[data-cancel-company-delete]").click();
    await page.locator("#company-delete-step1").waitFor({ state: "hidden" });
    await page.locator("[data-company-tab]").filter({ hasText: "ZZ Delete Co" }).waitFor();
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies WHERE name = 'ZZ Delete Co'").get().n, 1);

    await page.locator("[data-delete-company]").click();
    await page.locator("#company-delete-step1").waitFor();
    await page.locator("[data-confirm-company-delete]").click();
    await page.locator("#company-delete-step2").waitFor();
    assert.match(await page.locator("#company-delete-step2").innerText(), /Last chance: permanently delete ZZ Delete Co/);
    await page.locator("[data-cancel-company-delete]").click();
    await page.locator("#company-delete-step2").waitFor({ state: "hidden" });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies WHERE name = 'ZZ Delete Co'").get().n, 1);

    await page.locator("[data-delete-company]").click();
    await page.locator("[data-confirm-company-delete]").click();
    await page.locator("[data-permanent-delete-company]").click();
    await page.getByText("Deleted ZZ Delete Co.").waitFor();
    assert.equal(await page.locator("[data-company-tab]").filter({ hasText: "ZZ Delete Co" }).count(), 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM companies WHERE name = 'ZZ Delete Co'").get().n, 0);

    const portal = await fetch(`${base}/api/portal/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "zz.delete", pin: "246813" }),
    });
    assert.equal(portal.status, 401);

    await openAdminTab(page, "#tab-out");
    await page.locator("#panel-out").waitFor();
    await openAdminTab(page, "#tab-roster");
    await page.locator("#panel-roster").waitFor();
    await openAdminTab(page, "#tab-invoice");
    await page.locator("#panel-invoice").waitFor();
    await openAdminTab(page, "#tab-companies");
    await page.locator("#panel-companies").waitFor();
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
