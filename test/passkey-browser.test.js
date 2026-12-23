import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { openDatabase } from "../server/db.js";

const shots = "/opt/cursor/artifacts";

test("crew and admin can enroll, sign in, and revoke a passkey in Chrome", { timeout: 120_000 }, async () => {
  fs.mkdirSync(shots, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-passkey-browser-"));
  const db = openDatabase(path.join(dir, "app.sqlite"));
  await createEmployee(db, { username: "passkey.crew", name: "Passkey Crew", pin: "246810" });
  await createEmployee(db, {
    username: "passkey.admin",
    name: "Passkey Admin",
    pin: "correct-horse",
    role: "admin",
  });
  const app = createApp(db);
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "localhost", () => resolve(listening));
  });
  const { port } = server.address();
  const base = `http://localhost:${port}`;
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    const client = await context.newCDPSession(page);
    await client.send("WebAuthn.enable");
    await client.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    await page.goto(`${base}/`);
    const passkeyButton = page.locator("#passkey-login");
    await passkeyButton.waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Español" }).click();
    await page.screenshot({ path: path.join(shots, "passkey-01-login-es.png"), fullPage: true });
    assert.match(await passkeyButton.innerText(), /huella o cara/);
    await page.getByRole("button", { name: "English" }).click();
    await page.screenshot({ path: path.join(shots, "passkey-02-login-en.png"), fullPage: true });

    await page.locator("#login-username").fill("passkey.crew");
    await page.locator("#login-pin").fill("246810");
    await page.locator("#login-submit").click();
    await page.locator("#session-name").waitFor({ state: "visible" });
    const enroll = page.locator("#app-view .passkey-enroll");
    await enroll.waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(shots, "passkey-03-enroll.png"), fullPage: true });
    await enroll.click();
    await page.locator("#app-view .passkey-status").filter({ hasText: "This phone is ready" }).waitFor();
    await page.screenshot({ path: path.join(shots, "passkey-04-enrolled.png"), fullPage: true });

    await page.locator("#logout").click();
    await passkeyButton.waitFor({ state: "visible" });
    await passkeyButton.click();
    await page.locator("#session-name").waitFor({ state: "visible" });
    assert.match(await page.locator("#session-name").innerText(), /Passkey Crew/);
    await page.screenshot({ path: path.join(shots, "passkey-05-signed-in-with-passkey.png"), fullPage: true });

    await page.locator("#logout").click();
    await page.goto(`${base}/admin`);
    await page.locator("#admin-login-form").waitFor({ state: "visible" });
    await page.locator("#admin-passkey-login").waitFor({ state: "visible" });
    await page.screenshot({ path: path.join(shots, "passkey-06-admin-login.png"), fullPage: true });
    await page.locator("#admin-username").fill("passkey.admin");
    await page.locator("#admin-password").fill("correct-horse");
    await page.locator("#admin-login-submit").click();
    await page.locator("#admin-menu-open").click();
    await page.locator("#admin-nav.open").waitFor();
    await page.locator("#nav-settings").click();
    await page.locator("#tab-phones").waitFor({ state: "visible" });
    await page.locator("#tab-phones").click();
    const revoke = page.getByRole("button", { name: "Revoke this phone" });
    await revoke.waitFor({ state: "visible" });
    assert.match(await page.locator("#panel-phones").innerText(), /Android phone/);
    assert.match(await page.locator("#panel-phones").innerText(), /Passkey Crew/);
    await page.screenshot({ path: path.join(shots, "passkey-07-admin-revoke.png"), fullPage: true });
    page.once("dialog", (dialog) => dialog.accept());
    await revoke.click();
    await page.locator("#panel-phones").getByText("Revoked", { exact: true }).waitFor();
    await page.screenshot({ path: path.join(shots, "passkey-08-admin-revoked.png"), fullPage: true });

    await page.locator("#logout-mobile").click();
    await page.goto(`${base}/`);
    await passkeyButton.waitFor({ state: "visible" });
    await passkeyButton.click();
    await page.locator("#login-error").waitFor({ state: "visible" });
    assert.match(await page.locator("#login-error").innerText(), /PIN or password/);
    await page.screenshot({ path: path.join(shots, "passkey-09-revoked-passkey.png"), fullPage: true });
    await page.locator("#login-username").fill("passkey.crew");
    await page.locator("#login-pin").fill("246810");
    await page.locator("#login-submit").click();
    await page.locator("#session-name").waitFor({ state: "visible" });
    assert.match(await page.locator("#session-name").innerText(), /Passkey Crew/);
    await page.screenshot({ path: path.join(shots, "passkey-10-pin-fallback.png"), fullPage: true });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
