import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import { assignProject, createCompany, setProjectOwner } from "../server/companies.js";
import { openDatabase } from "../server/db.js";
import { mailboxJobLabel } from "../server/mailbox.js";
import { projectLabel } from "../server/labels.js";
import { weekEndingForInstant, weekStartMonday } from "../server/time.js";
import { actionLabel } from "../public/activity-text.js";
import { setLang, t } from "../public/i18n.js";

async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-mail-"));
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
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

function punch(db, { employeeId, projectId, clockIn, clockOut, hours }) {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO punches (
       id, employee_id, project_id, clock_in_at, clock_out_at, hours, in_status, out_status
     ) VALUES (?, ?, ?, ?, ?, ?, 'no_location', 'no_location')`,
  ).run(id, employeeId, projectId, clockIn, clockOut, hours);
  return id;
}

test("mailbox job labels are the company and site address, and a PO name is left off", () => {
  const normal = {
    name: "ZZ TEST Yard",
    companyName: "ZZ TEST Co",
    companyAddress: "100 Fake St",
    companyCity: "Dallas",
  };
  assert.equal(mailboxJobLabel(normal), projectLabel(normal));
  assert.equal(mailboxJobLabel(normal), "ZZ TEST Co, 100 Fake St, Dallas — ZZ TEST Yard");
  assert.equal(
    mailboxJobLabel({ ...normal, name: "PO 4401" }),
    "ZZ TEST Co, 100 Fake St, Dallas",
  );
  assert.equal(
    mailboxJobLabel({ ...normal, name: "P.O. 12" }),
    "ZZ TEST Co, 100 Fake St, Dallas",
  );
  assert.equal(
    mailboxJobLabel({ ...normal, name: "Purchase Order 9" }),
    "ZZ TEST Co, 100 Fake St, Dallas",
  );
  assert.equal(mailboxJobLabel({ name: "PO 1" }), "");
});

test("a company flag stays in every admin's mailbox and names the responsible admin", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const office = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ TEST Office",
      pin: "correct-horse",
      role: "admin",
    });
    const viewer = await createEmployee(db, {
      username: "viewer.admin",
      name: "ZZ TEST Viewer",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "zz.worker", name: "ZZ TEST Worker", pin: "246810" });
    const project = createProjectUnowned(db, "ZZ TEST Yard");
    const company = createCompany(
      db,
      { name: "ZZ TEST Co", ownerId: office.id, address: "100 Fake St", city: "Dallas" },
      "test",
    );
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "ZZ TEST Foreman",
      worker.id,
    );
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    punch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 6,
    });

    const officeLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const viewerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "viewer.admin", pin: "correct-horse" },
    });
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker", pin: "246810" },
    });
    assert.equal(officeLogin.response.status, 200);
    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: officeLogin.data.token,
      body: { username: "zz.client", pin: "135791", active: true },
    });
    const foreman = await request(base, `/api/admin/companies/${company.id}/foremen`, {
      method: "POST",
      token: officeLogin.data.token,
      body: { name: "ZZ TEST Foreman", pin: "222333" },
    });
    assert.equal(foreman.response.status, 201);
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "ZZ TEST Worker" },
    });
    assert.equal(submitted.response.status, 201);
    const portalLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.client", foreman: "ZZ TEST Foreman", pin: "222333" },
    });
    const flagged = await request(base, `/api/portal/timesheets/${submitted.data.id}/flag`, {
      method: "POST",
      token: portalLogin.data.token,
      body: { pin: "222333", note: "Hours look short." },
    });
    assert.equal(flagged.response.status, 200);

    const crewDenied = await request(base, "/api/admin/mailbox", { token: workerLogin.data.token });
    assert.equal(crewDenied.response.status, 403);
    const officeBox = await request(base, "/api/admin/mailbox", { token: officeLogin.data.token });
    const viewerBox = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.equal(officeBox.response.status, 200);
    assert.equal(viewerBox.response.status, 200);
    assert.equal(officeBox.data.items.length, 1);
    assert.equal(viewerBox.data.items[0].id, officeBox.data.items[0].id);
    const item = officeBox.data.items[0];
    assert.equal(item.kind, "flag");
    assert.equal(item.status, "open");
    assert.equal(item.workerName, "ZZ TEST Worker");
    assert.equal(item.actorName, "ZZ TEST Co");
    assert.equal(item.note, "Hours look short.");
    assert.equal(item.projectName, "ZZ TEST Co, 100 Fake St, Dallas — ZZ TEST Yard");
    assert.equal(/po\b/i.test(item.projectName), false);
    assert.equal(item.responsible, null);
    assert.equal(db.prepare("SELECT owner_id FROM projects WHERE id = ?").get(project.id).owner_id, null);
    assert.equal(item.punches.length, 1);

    const kevin = await createEmployee(db, {
      username: "k.posadas",
      name: "ZZ TEST Kevin",
      pin: "correct-horse",
      role: "admin",
    });
    db.prepare("UPDATE employees SET active = 0 WHERE id = ?").run(kevin.id);
    const stillBlank = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.equal(stillBlank.data.items[0].responsible, null);
    db.prepare("UPDATE employees SET active = 1 WHERE id = ?").run(kevin.id);
    const kevinBox = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.deepEqual(kevinBox.data.items[0].responsible, { name: "ZZ TEST Kevin", username: "k.posadas" });

    const patrick = await createEmployee(db, {
      username: "p.mireles",
      name: "ZZ TEST Patrick",
      pin: "246811",
      role: "employee",
    });
    const stillKevin = await request(base, "/api/admin/mailbox", { token: officeLogin.data.token });
    assert.equal(stillKevin.data.items[0].responsible.username, "k.posadas");
    db.prepare("UPDATE employees SET role = 'admin', active = 0 WHERE id = ?").run(patrick.id);
    const patrickOff = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.equal(patrickOff.data.items[0].responsible.username, "k.posadas");
    db.prepare("UPDATE employees SET active = 1 WHERE id = ?").run(patrick.id);
    const patrickOn = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.deepEqual(patrickOn.data.items[0].responsible, { name: "ZZ TEST Patrick", username: "p.mireles" });
    assert.equal(db.prepare("SELECT owner_id FROM projects WHERE id = ?").get(project.id).owner_id, null);

    setProjectOwner(db, project.id, office.id, "test");
    const owned = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.deepEqual(owned.data.items[0].responsible, { name: "ZZ TEST Office", username: "office.admin" });

    const again = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "ZZ TEST Worker" },
    });
    assert.equal(again.response.status, 201);
    assert.equal(
      db.prepare("SELECT id FROM timesheet_flags WHERE employee_id = ? AND project_id = ?").get(worker.id, project.id),
      undefined,
    );
    const kept = await request(base, "/api/admin/mailbox", { token: viewerLogin.data.token });
    assert.equal(kept.data.items.length, 1);
    assert.equal(kept.data.items[0].note, "Hours look short.");
    assert.equal(kept.data.items[0].status, "open");

    const flaggedAgain = await request(base, `/api/portal/timesheets/${again.data.id}/flag`, {
      method: "POST",
      token: portalLogin.data.token,
      body: { pin: "222333", note: "Still short." },
    });
    assert.equal(flaggedAgain.response.status, 200);
    const signedThird = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "ZZ TEST Worker" },
    });
    assert.equal(signedThird.response.status, 201);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM timesheet_flags").get().n, 0);
    const both = await request(base, "/api/admin/mailbox", { token: officeLogin.data.token });
    assert.deepEqual(
      both.data.items.map((row) => row.note),
      ["Still short.", "Hours look short."],
    );
    const activity = await request(base, "/api/admin/activity?limit=50", { token: viewerLogin.data.token });
    const flags = activity.data.entries.filter((entry) => entry.action === "mailbox.flag");
    assert.equal(flags.length, 2);
    assert.equal(flags[0].actor, "ZZ TEST Co");
    assert.equal(flags[0].after.name, "ZZ TEST Worker");
    assert.equal(actionLabel("mailbox.flag"), "Flagged a problem");
    assert.equal(viewer.id.length > 0, true);
  } finally {
    await harness.close();
  }
});

test("an hour edit needs a reason, shows it to the client, forces a new signature, and can be handled", async () => {
  const harness = await start();
  const { db, base } = harness;
  try {
    const office = await createEmployee(db, {
      username: "office.admin",
      name: "ZZ TEST Office",
      pin: "correct-horse",
      role: "admin",
    });
    const other = await createEmployee(db, {
      username: "other.admin",
      name: "ZZ TEST Other",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "zz.worker", name: "ZZ TEST Worker", pin: "246810" });
    const project = createProjectUnowned(db, "ZZ TEST Yard");
    db.prepare("UPDATE projects SET owner_id = ? WHERE id = ?").run(office.id, project.id);
    const company = createCompany(
      db,
      { name: "ZZ TEST Co", ownerId: other.id, address: "100 Fake St", city: "Dallas" },
      "test",
    );
    assignProject(db, project.id, company.id, "test");
    db.prepare("UPDATE employees SET assigned_project_id = ?, assigned_foreman = ? WHERE id = ?").run(
      project.id,
      "ZZ TEST Foreman",
      worker.id,
    );
    const monday = weekStartMonday(weekEndingForInstant(new Date()));
    const punchId = punch(db, {
      employeeId: worker.id,
      projectId: project.id,
      clockIn: `${monday}T15:00:00.000Z`,
      clockOut: `${monday}T21:00:00.000Z`,
      hours: 6,
    });
    const officeLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "office.admin", pin: "correct-horse" },
    });
    const otherLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "other.admin", pin: "correct-horse" },
    });
    const workerLogin = await request(base, "/api/login", {
      method: "POST",
      body: { username: "zz.worker", pin: "246810" },
    });
    await request(base, `/api/admin/companies/${company.id}/portal`, {
      method: "POST",
      token: officeLogin.data.token,
      body: { username: "zz.client", pin: "135791", active: true },
    });
    const submitted = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "ZZ TEST Worker" },
    });
    assert.equal(submitted.response.status, 201);

    const silent = await request(base, `/api/admin/punches/${punchId}/correct`, {
      method: "POST",
      token: officeLogin.data.token,
      body: { clockInAt: `${monday}T16:00:00.000Z`, reason: "   " },
    });
    assert.equal(silent.response.status, 400);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mailbox_items WHERE kind = 'hours'").get().n, 0);
    assert.ok(db.prepare("SELECT id FROM timesheets WHERE id = ?").get(submitted.data.id));

    const corrected = await request(base, `/api/admin/punches/${punchId}/correct`, {
      method: "POST",
      token: officeLogin.data.token,
      body: { clockInAt: `${monday}T16:00:00.000Z`, reason: "Foreman called about a late start." },
    });
    assert.equal(corrected.response.status, 200);
    assert.equal(corrected.data.resigned, true);
    const week = await request(base, "/api/week", { token: workerLogin.data.token });
    assert.equal(week.data.submission, null);
    assert.ok(week.data.reset);
    const box = await request(base, "/api/admin/mailbox", { token: otherLogin.data.token });
    assert.equal(box.data.items.length, 1);
    assert.equal(box.data.items[0].kind, "hours");
    assert.equal(box.data.items[0].status, "open");
    assert.equal(box.data.items[0].note, "Foreman called about a late start.");
    assert.equal(box.data.items[0].actorName, "ZZ TEST Office");
    assert.deepEqual(box.data.items[0].responsible, { name: "ZZ TEST Office", username: "office.admin" });
    assert.equal(box.data.items[0].projectName.includes("PO"), false);

    const resigned = await request(base, "/api/timesheets", {
      method: "POST",
      token: workerLogin.data.token,
      body: { signature: "ZZ TEST Worker" },
    });
    assert.equal(resigned.response.status, 201);
    const portalLogin = await request(base, "/api/portal/login", {
      method: "POST",
      body: { username: "zz.client", pin: "135791" },
    });
    const client = await request(base, "/api/portal/timesheets", { token: portalLogin.data.token });
    assert.equal(JSON.stringify(client.data).includes("correction_reason"), false);
    assert.deepEqual(client.data.timesheets[0].hourEdits, [{ reason: "Foreman called about a late start." }]);

    const opened = await request(base, `/api/admin/mailbox/${box.data.items[0].id}/open`, {
      method: "POST",
      token: otherLogin.data.token,
      body: {},
    });
    assert.equal(opened.response.status, 200);
    assert.equal(opened.data.weekEnding, box.data.items[0].weekEnding);
    const handled = await request(base, `/api/admin/mailbox/${box.data.items[0].id}/handled`, {
      method: "POST",
      token: otherLogin.data.token,
      body: {},
    });
    assert.equal(handled.response.status, 200);
    assert.equal(handled.data.status, "handled");
    const again = await request(base, `/api/admin/mailbox/${box.data.items[0].id}/handled`, {
      method: "POST",
      token: officeLogin.data.token,
      body: {},
    });
    assert.equal(again.response.status, 409);
    const after = await request(base, "/api/admin/mailbox", { token: officeLogin.data.token });
    assert.equal(after.data.items[0].status, "handled");
    assert.equal(after.data.items[0].note, "Foreman called about a late start.");
    const missing = await request(base, "/api/admin/mailbox/not-a-real-item/open", {
      method: "POST",
      token: officeLogin.data.token,
      body: {},
    });
    assert.equal(missing.response.status, 404);

    const activity = await request(base, "/api/admin/activity?limit=20", { token: officeLogin.data.token });
    const actions = activity.data.entries.map((entry) => entry.action);
    assert.ok(actions.includes("punch.correct"));
    assert.ok(actions.includes("mailbox.open"));
    assert.ok(actions.includes("mailbox.handle"));
    assert.equal(actionLabel("mailbox.open"), "Opened the week");
    assert.equal(actionLabel("mailbox.handle"), "Marked handled");
    const page = fs.readFileSync(new URL("../public/dashboard.js", import.meta.url), "utf8");
    assert.match(page, /Open the week/);
    assert.match(page, /Mark handled/);
    assert.match(page, /Fix hours/);
    assert.match(page, /\/api\/admin\/punches\//);
    assert.doesNotMatch(page, /\/api\/agent\/commands/);
    setLang("es");
    try {
      assert.equal(t("Mailbox"), "Buzón");
      assert.equal(t("Open the week"), "Abrir la semana");
      assert.equal(t("Mark handled"), "Marcar como atendido");
      assert.equal(t("Hours were changed: {reason}", { reason: "tarde" }), "Las horas cambiaron: tarde");
    } finally {
      setLang("en");
    }
  } finally {
    await harness.close();
  }
});

function createProjectUnowned(db, name) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO projects (id, name, active, created_at, owner_id) VALUES (?, ?, 1, ?, NULL)").run(
    id,
    name,
    new Date().toISOString(),
  );
  return { id, name };
}
