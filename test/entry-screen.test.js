process.env.FIELD_ENCRYPTION_KEY = "cd".repeat(32);

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { setCompanyPortal } from "../server/portal.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-entry-"));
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
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { response, text, data };
}

test("the main screen has four entry tabs and the other entry URLs still serve", async () => {
  const harness = await start();
  try {
    const home = await request(harness.base, "/");
    assert.equal(home.response.status, 200);
    assert.match(home.text, /id="entry-tabs"/);
    assert.match(home.text, /Existing Employee/);
    assert.match(home.text, /New Employee/);
    assert.match(home.text, />Partner</);
    assert.doesNotMatch(home.text, /id="tab-company"[^>]*>Company</);
    assert.match(home.text, /Administration/);
    assert.match(home.text, /id="tab-existing"[^>]*aria-selected="true"/);
    assert.match(home.text, /id="login-form"/);
    assert.match(home.text, /id="company-login-form"/);
    assert.match(home.text, /id="admin-entry-form"/);
    assert.match(home.text, /href="\/apply"/);
    assert.match(home.text, /href="\/apply#existing"/);
    assert.match(home.text, /Existing employee\? Set up your login/);
    assert.match(home.text, /id="pending-panel"/);
    assert.match(home.text, /lang-toggle/);
    assert.doesNotMatch(home.text, /name="foreman"/);
    assert.doesNotMatch(home.text, /Administrator/);

    for (const urlPath of ["/", "/admin", "/portal", "/apply"]) {
      const page = await request(harness.base, urlPath);
      assert.equal(page.response.status, 200, urlPath);
    }

    const admin = await request(harness.base, "/admin");
    assert.match(admin.text, /id="admin-login-form"/);
    const portal = await request(harness.base, "/portal");
    assert.match(portal.text, /Company foremen sign in here/);
    assert.match(portal.text, /id="login-form"/);
    assert.match(portal.text, /id="partner-dashboard"/);
    assert.match(portal.text, /Partner Dashboard/);
    const apply = await request(harness.base, "/apply");
    assert.match(apply.text, /id="apply-form"/);
    assert.match(apply.text, /Continue/);
  } finally {
    await harness.close();
  }
});

test("crew, company, and admin login flows still work on the existing APIs", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "fake.admin",
      name: "Fake Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "fake.worker", name: "Fake Worker", pin: "246810" });
    const company = createCompany(db, { name: "Fake Co", ownerId: admin.id, city: "Dallas" }, "test");
    await setCompanyPortal(db, company.id, { username: "fake.company", pin: "135792", active: true }, "test");

    const crew = await request(base, "/api/login", {
      method: "POST",
      body: { username: "fake.worker", pin: "246810" },
    });
    assert.equal(crew.response.status, 200);
    assert.equal(crew.data.employee.role, "employee");
    const crewMe = await request(base, "/api/me", { token: crew.data.token });
    assert.equal(crewMe.response.status, 200);
    assert.equal(crewMe.data.username, "fake.worker");

    const badCrew = await request(base, "/api/login", {
      method: "POST",
      body: { username: "fake.worker", pin: "000000" },
    });
    assert.equal(badCrew.response.status, 401);
    assert.equal(badCrew.data.error, "Invalid username or PIN.");

    const companyLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "fake.company", pin: "135792" },
    });
    assert.equal(companyLogin.response.status, 200);
    const queue = await request(base, "/api/portal/timesheets", { token: companyLogin.data.token });
    assert.equal(queue.response.status, 200);

    const badCompany = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "fake.company", pin: "000000" },
    });
    assert.equal(badCompany.response.status, 401);
    assert.equal(badCompany.data.error, "Invalid username or PIN.");

    const adminLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "fake.admin", pin: "correct-horse" },
    });
    assert.equal(adminLogin.response.status, 200);
    assert.equal(adminLogin.data.employee.role, "admin");
    const review = await request(base, "/api/admin/week", { token: adminLogin.data.token });
    assert.equal(review.response.status, 200);

    const badAdmin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "fake.admin", pin: "wrong-password" },
    });
    assert.equal(badAdmin.response.status, 401);
    assert.equal(badAdmin.data.error, "Invalid username or PIN.");
  } finally {
    await harness.close();
  }
});
