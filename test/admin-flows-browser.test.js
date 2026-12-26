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

async function sign(page, selector) {
  const canvas = page.locator(selector);
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 28);
  await page.mouse.up();
}

async function fillHirePacket(page, { existing = false } = {}) {
  await page.locator("#hire-form").waitFor();
  if (await page.locator("#step-intro").isVisible()) {
    await page.locator("#step-intro [data-next]").click();
  }
  await page.locator("#step-w9").waitFor({ state: "visible" });
  if (existing) {
    await page.locator("#contact-address1").fill("123 Fake Street");
    await page.locator("#contact-city").fill("Dallas");
    await page.locator("#contact-state").selectOption("TX");
    await page.locator("#contact-zip").fill("75201");
    await page.locator("#contact-emergency-name").fill("Pat Example");
    await page.locator("#contact-emergency-relationship").fill("Sibling");
    await page.locator("#contact-emergency-phone").fill("2145550198");
  }
  await page.locator("#first-name").fill(existing ? "Casey" : "Mock");
  await page.locator("#last-name").fill(existing ? "Nguyen" : "Applicant");
  await page.locator("#packet-w9-class").selectOption("individual");
  await page.locator("#ssn").fill("");
  assert.equal(await page.locator("#packet-w9-certified").isChecked(), false);
  await page.locator("#step-w9 [data-next]").click();

  await page.locator("#step-i9").waitFor({ state: "visible" });
  await page.locator("#dob").fill("1990-04-02");
  await page.locator("input[name=citizenship][value=citizen]").check();
  await page.locator("input[name=preparerUsed][value=no]").check();
  await page.locator("#step-i9 [data-next]").click();

  await page.locator("#step-deposit").waitFor({ state: "visible" });
  await page.locator("input[name=payMethod][value=check_pickup]").check();
  await page.locator("#step-deposit [data-next]").click();

  await page.locator("#step-sign").waitFor({ state: "visible" });
  await page.locator("#ack-at-will").check();
  await page.locator("#ack-truthful").check();
  await sign(page, "#signature-pad");
  await page.locator("#submit-packet").click();
}

test("admin and onboarding flows work on desktop and a phone", { timeout: 180_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-admin-flows-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  await createEmployee(db, { username: "flow.admin", name: "Flow Admin", pin: "correct-horse", role: "superadmin" });
  const app = createApp(db, { trustProxy: true });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: true });

  async function walk(viewport) {
    const page = await browser.newPage({
      viewport,
      isMobile: viewport.width < 500,
      hasTouch: viewport.width < 500,
    });
    const errors = [];
    const failed = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !/favicon|404/.test(msg.text())) errors.push(msg.text());
    });
    page.on("response", (response) => {
      if (response.status() >= 400 && !response.url().includes("/api/login") && !response.url().includes("favicon")) {
        failed.push(`${response.status()} ${response.url()}`);
      }
    });

    await page.goto(`${base}/admin`);
    if (await page.locator("#admin-username").isVisible()) {
      await page.locator("#admin-username").fill("flow.admin");
      await page.locator("#admin-password").fill("correct-horse");
      await page.locator("#admin-login-submit").click();
    }
    await page.locator("#who").waitFor();

    await openAdminTab(page, "#tab-roster");
    await page.locator("#roster-add").click();
    await page.locator("#create-worker").waitFor();
    const workerName = `Casey Crew ${viewport.width}`;
    await page.locator("#create-worker [name=name]").fill(workerName);
    await page.locator("#create-worker [name=trade]").selectOption("Welding");
    await page.locator("#create-worker button[type=submit]").click();
    await page.getByRole("button", { name: workerName }).waitFor();
    await page.getByRole("button", { name: workerName }).click();
    await page.locator("#edit-worker-trade").waitFor();
    assert.match(await page.locator("#panel-roster").innerText(), /Welding/);
    await page.locator("#edit-worker-trade [name=trade]").selectOption("Other");
    await page.locator("#edit-worker-trade [name=tradeOther]").fill("Low voltage");
    await page.locator("#edit-worker-trade button[type=submit]").click();
    await page.getByText("Low voltage").waitFor();

    await page.locator("#roster-back").click();
    await page.locator("#roster-add").click();
    await page.locator("#create-worker [name=name]").fill(`Blank Trade ${viewport.width}`);
    await page.locator("#create-worker button[type=submit]").click();
    await page.getByRole("button", { name: `Blank Trade ${viewport.width}` }).waitFor();

    await openAdminTab(page, "#tab-companies");
    await page.locator("#create-company").waitFor();
    const companyName = `Unity ${viewport.width}`;
    await page.locator("#create-company [name=name]").fill(companyName);
    await page.locator("#save-company").click();
    await page.locator("[data-company-tab]").filter({ hasText: companyName }).waitFor();
    await page.locator("[data-company-tab]").filter({ hasText: companyName }).click();
    await page.locator(".company-card .add-site-form").waitFor();
    const siteName = `100 Main St ${viewport.width}`;
    await page.locator(".add-site-form [name=name]").fill(siteName);
    await page.locator(".add-site-form button[type=submit]").click();
    await page.locator(`[data-site-name='${siteName}']`).waitFor();

    await page.locator(".add-company-worker [name=workerId]").selectOption({ label: `${workerName} · Low voltage` });
    await page.locator(".add-company-worker [name=trade]").selectOption("Welding");
    const siteValue = await page.locator(".add-company-worker [name=projectId] option").nth(1).getAttribute("value");
    await page.locator(".add-company-worker [name=projectId]").selectOption(siteValue);
    await page.locator(".add-company-worker [name=hourlyRate]").fill("28.50");
    await page.locator(".add-company-worker button[type=submit]").click();
    await page.locator(".company-crew .worker-row").filter({ hasText: workerName }).waitFor();
    await page.reload();
    if (await page.locator("#admin-username").isVisible()) {
      await page.locator("#admin-username").fill("flow.admin");
      await page.locator("#admin-password").fill("correct-horse");
      await page.locator("#admin-login-submit").click();
    }
    await page.locator("#who").waitFor();
    await openAdminTab(page, "#tab-companies");
    await page.locator("[data-company-tab]").filter({ hasText: companyName }).click();
    await page.locator(".company-card").waitFor();
    await page.locator(".company-crew .worker-row").filter({ hasText: workerName }).waitFor();
    await openAdminTab(page, "#tab-roster");
    await page.getByRole("button", { name: workerName }).click();
    assert.match(await page.locator("#panel-roster").innerText(), new RegExp(`${companyName}|Welding|28\\.50|100 Main`));

    const apply = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    apply.on("pageerror", (error) => errors.push(String(error)));
    await apply.goto(`${base}/apply#existing`);
    await apply.locator("#existing-form").waitFor();
    assert.equal(await apply.locator("#existing-form [name=companyId]").count(), 0);
    await apply.locator("#existing-trade").selectOption("Electrical");
    await apply.locator("#existing-username").fill(`exist.${viewport.width}`);
    await apply.locator("#existing-pin").fill("135792");
    await apply.locator("#existing-confirm").fill("135792");
    await apply.locator("#existing-last4").fill("");
    await apply.locator("#existing-submit").click();
    await apply.locator("#hire-form").waitFor();
    assert.equal(await apply.locator("#packet-trade").inputValue(), "Electrical");
    await apply.locator("#packet-trade").selectOption("Plumbing");
    await fillHirePacket(apply, { existing: true });
    await apply.locator("#waiting-panel").waitFor({ state: "visible" });
    await apply.close();

    const applicant = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    applicant.on("pageerror", (error) => errors.push(String(error)));
    await applicant.goto(`${base}/apply`);
    await applicant.locator("#step-welcome [data-next]").click();
    await applicant.locator("#position").selectOption("Welding");
    await applicant.locator("#step-position [data-next]").click();
    await applicant.locator("#years").fill("5");
    await applicant.locator("input[name=ownTools][value=yes]").check();
    await applicant.locator("input[name=driversLicense][value=yes]").check();
    await applicant.locator("input[name=willingToTravel][value=no]").check();
    await applicant.locator("input[name=preferredLanguage][value=english]").check();
    await applicant.locator("#step-questions [data-next]").click();
    const applicantLast = viewport.width < 500 ? "ApplicantPhone" : "ApplicantDesk";
    await applicant.locator("#first-name").fill("Mock");
    await applicant.locator("#last-name").fill(applicantLast);
    await applicant.locator("#phone").fill("2145550199");
    await applicant.locator("#email").fill(`mock.${viewport.width}@example.com`);
    await applicant.locator("#address1").fill("123 Fake Street");
    await applicant.locator("#city").fill("Dallas");
    await applicant.locator("#state").selectOption("TX");
    await applicant.locator("#zip").fill("75201");
    await applicant.locator("#availability").fill("2026-12-15");
    await applicant.locator("#consent").check();
    await applicant.locator("#step-application [data-next]").click();
    await applicant.locator("#emergency-name").fill("Pat Example");
    await applicant.locator("#emergency-relationship").fill("Sibling");
    await applicant.locator("#emergency-phone").fill("2145550198");
    await applicant.locator("#submit-application").click();
    await applicant.locator("#step-thanks").waitFor();
    await applicant.close();

    await page.goto(`${base}/admin/applicants`);
    await page.getByRole("button", { name: new RegExp(`Mock ${applicantLast}`) }).click();
    await page.getByRole("button", { name: "Send new-hire packet" }).click();
    const hireUrl = await page.locator("#hire-link").inputValue();
    const hire = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    hire.on("pageerror", (error) => errors.push(String(error)));
    await hire.goto(hireUrl);
    await hire.locator("#hire-form").waitFor();
    assert.equal(await hire.locator("#packet-trade").inputValue(), "Welding");
    await hire.locator("#hire-form").waitFor();
    if (await hire.locator("#step-intro").isVisible()) {
      await hire.locator("#step-intro [data-next]").click();
    }
    await hire.locator("#step-w9").waitFor({ state: "visible" });
    await hire.locator("#first-name").fill("Mock");
    await hire.locator("#last-name").fill(applicantLast);
    await hire.locator("#packet-w9-class").selectOption("individual");
    await hire.locator("#ssn").fill("");
    await hire.locator("#step-w9 [data-next]").click();
    await hire.locator("#step-i9").waitFor({ state: "visible" });
    await hire.locator("#dob").fill("1990-04-02");
    await hire.locator("input[name=citizenship][value=citizen]").check();
    await hire.locator("input[name=preparerUsed][value=no]").check();
    await hire.locator("#step-i9 [data-next]").click();
    await hire.locator("#step-deposit").waitFor({ state: "visible" });
    await hire.locator("input[name=payMethod][value=check_pickup]").check();
    await hire.locator("#step-deposit [data-next]").click();
    await hire.locator("#step-sign").waitFor({ state: "visible" });
    await hire.locator("#ack-at-will").check();
    await hire.locator("#ack-truthful").check();
    await sign(hire, "#signature-pad");
    await hire.locator("#submit-packet").click();
    await hire.locator("#step-thanks").waitFor();
    await hire.close();

    await page.goto(`${base}/admin/applicants`);
    await page.getByRole("button", { name: new RegExp(`Mock ${applicantLast}`) }).click();
    await page.getByRole("button", { name: "Open new-hire packet" }).click();
    await page.locator(".packet-edit").waitFor();
    await page.locator(".packet-edit [name=firstName]").fill("Pat");
    await page.locator(".packet-edit [name=lastName]").fill("Morales");
    await page.locator(".packet-edit [name=trade]").selectOption("Plumbing");
    await page.getByRole("button", { name: "Save & mark done" }).click();
    await page.getByText(/Finalized/).waitFor();
    await page.reload();
    await page.getByRole("button", { name: new RegExp(`Pat Morales|Mock ${applicantLast}`) }).first().click();
    await page.getByRole("button", { name: "Open new-hire packet" }).click();
    await page.getByText(/Finalized/).waitFor();
    assert.equal(await page.locator(".packet-edit [name=trade]").inputValue(), "Plumbing");

    assert.deepEqual(errors, []);
    assert.deepEqual(failed.filter((item) => !item.includes("/api/admin/applicants") || item.startsWith("5")), []);
    await page.close();
  }

  try {
    await walk({ width: 1280, height: 800 });
    await walk({ width: 390, height: 844 });
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
