import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEmployee } from "../server/accounts.js";
import { createApp } from "../server/app.js";
import {
  MAX_UPLOAD_BYTES,
  classifyUpload,
  contentDispositionAttachment,
  resolveUploadDir,
  safeOriginalName,
  uploadByteLimit,
} from "../server/documents.js";
import { openDatabase } from "../server/db.js";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-worker-docs-"));
}

function asFile(bytes, name, type) {
  return new File([bytes], name, { type });
}

async function start(options = {}) {
  const dir = tempDir();
  const uploadDir = path.join(dir, "uploads");
  const db = openDatabase(path.join(dir, "app.sqlite"));
  const app = createApp(db, { uploadDir, ...options });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const { port } = server.address();
  return {
    db,
    uploadDir,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function login(base, username, pin) {
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, pin }),
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  return data.token;
}

async function upload(base, token, file, fields = {}) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  if (file) body.append("file", file);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${base}/api/documents`, { method: "POST", headers, body });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { response, data, text };
}

test("upload directory follows the database unless UPLOAD_DIR is set", () => {
  assert.equal(MAX_UPLOAD_BYTES, 15 * 1024 * 1024);
  assert.equal(uploadByteLimit(undefined), MAX_UPLOAD_BYTES);
  assert.equal(uploadByteLimit(MAX_UPLOAD_BYTES + 50), MAX_UPLOAD_BYTES);
  assert.equal(uploadByteLimit(1024), 1024);
  assert.equal(resolveUploadDir("/data/airmazterz.sqlite", {}), "/data/uploads");
  assert.equal(resolveUploadDir("/tmp/app.sqlite", {}), "/tmp/uploads");
  assert.equal(resolveUploadDir("/data/airmazterz.sqlite", { UPLOAD_DIR: "  " }), "/data/uploads");
  assert.equal(resolveUploadDir("/data/airmazterz.sqlite", { UPLOAD_DIR: "/var/airmazterz-docs" }), "/var/airmazterz-docs");
  assert.equal(safeOriginalName("../../id card.png", ".png"), "id card.png");
  assert.equal(safeOriginalName("..\\..\\secret.png", ".png"), "secret.png");
  assert.match(contentDispositionAttachment("SAMPLE - NOT A REAL ID.png"), /^attachment;/);
  assert.match(contentDispositionAttachment("SAMPLE - NOT A REAL ID.png"), /filename="SAMPLE - NOT A REAL ID.png"/);
});

test("allowlist accepts pdf and images and rejects mismatches", () => {
  assert.equal(classifyUpload("a.PDF", "application/pdf", Buffer.from("%PDF-1.4\n"))?.ext, ".pdf");
  assert.equal(classifyUpload("a.jpeg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0x00]))?.ext, ".jpg");
  assert.equal(classifyUpload("a.png", "image/png", PNG)?.ext, ".png");
  assert.equal(classifyUpload("note.png", "image/png", Buffer.from("<html></html>")), null);
  assert.equal(classifyUpload("virus.exe", "image/png", PNG), null);
  assert.equal(classifyUpload("note.png", "text/html", PNG), null);
});

test("a worker uploads and sees only their own documents; another worker cannot read them; an admin can", async () => {
  const harness = await start();
  const { db, base, uploadDir } = harness;
  try {
    await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const worker = await createEmployee(db, { username: "mock.test.worker", name: "Mock Test Worker", pin: "135790" });
    const other = await createEmployee(db, { username: "zz.other", name: "ZZ Other Worker", pin: "246810" });
    const token = await login(base, "mock.test.worker", "135790");
    const otherToken = await login(base, "zz.other", "246810");
    const admin = await login(base, "zz.admin", "correct-horse");

    const anon = await upload(base, "", asFile(PNG, "SAMPLE - NOT A REAL ID.png", "image/png"), {
      documentType: "drivers_license",
    });
    assert.equal(anon.response.status, 401);
    assert.equal(anon.text.includes("SAMPLE"), false);
    assert.equal(fs.existsSync(uploadDir), false);

    const asAdmin = await upload(base, admin, asFile(PNG, "SAMPLE - NOT A REAL ID.png", "image/png"), {
      documentType: "drivers_license",
    });
    assert.equal(asAdmin.response.status, 403);
    assert.equal(asAdmin.data.error, "Worker login required.");
    assert.equal(fs.existsSync(uploadDir), false);

    const badType = await upload(base, token, asFile(Buffer.from("<html></html>"), "note.png", "image/png"), {
      documentType: "drivers_license",
    });
    assert.equal(badType.response.status, 400);
    assert.match(badType.data.error, /PDF, image, Word, or Excel/);

    const missingType = await upload(base, token, asFile(PNG, "SAMPLE - NOT A REAL ID.png", "image/png"));
    assert.equal(missingType.response.status, 400);
    assert.equal(missingType.data.error, "Choose a document type.");

    const saved = await upload(base, token, asFile(PNG, "SAMPLE - NOT A REAL ID.png", "image/png"), {
      documentType: "drivers_license",
      employeeId: other.id,
    });
    assert.equal(saved.response.status, 201);
    assert.equal(saved.data.typeLabel, "Driver's license / State ID");
    assert.equal(saved.data.documentType, "drivers_license");
    assert.equal(saved.data.filename, "SAMPLE - NOT A REAL ID.png");
    assert.equal(saved.data.contentType, "image/png");
    assert.equal(saved.data.storedName, undefined);
    assert.match(saved.data.centralTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} CT$/);

    const sneaky = await upload(base, token, asFile(PDF, "../../ZZ Contract.pdf", "application/pdf"), {
      documentType: "certification",
    });
    assert.equal(sneaky.response.status, 201);
    assert.equal(sneaky.data.filename, "ZZ Contract.pdf");
    assert.equal(sneaky.data.typeLabel, "Certification / License");

    const names = fs.readdirSync(uploadDir).sort();
    assert.equal(names.length, 2);
    for (const name of names) {
      assert.match(name, /^[0-9a-f-]{36}\.(png|pdf)$/);
      assert.equal(name.includes("SAMPLE"), false);
      assert.equal(name.includes(".."), false);
    }
    const storedPng = db
      .prepare("SELECT stored_name FROM worker_documents WHERE original_name = ? AND employee_id = ?")
      .get("SAMPLE - NOT A REAL ID.png", worker.id).stored_name;
    assert.deepEqual(fs.readFileSync(path.join(uploadDir, storedPng)), PNG);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM worker_documents WHERE employee_id = ?").get(other.id).n,
      0,
    );

    const ownList = await fetch(`${base}/api/documents?employeeId=${other.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const ownBody = await ownList.json();
    assert.equal(ownList.status, 200);
    assert.equal(ownBody.documents.length, 2);
    assert.equal(ownBody.documents.some((doc) => doc.filename === "SAMPLE - NOT A REAL ID.png"), true);
    assert.equal(JSON.stringify(ownBody).includes(storedPng), false);
    assert.equal(JSON.stringify(ownBody).includes(other.id), false);

    const otherList = await fetch(`${base}/api/documents`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    const otherBody = await otherList.json();
    assert.equal(otherList.status, 200);
    assert.deepEqual(otherBody.documents, []);
    assert.equal(JSON.stringify(otherBody).includes("SAMPLE"), false);

    const ownFile = ownBody.documents.find((doc) => doc.filename === "SAMPLE - NOT A REAL ID.png");
    const otherRead = await fetch(`${base}/api/documents/${ownFile.id}`, {
      headers: { Authorization: `Bearer ${otherToken}` },
    });
    const otherReadText = await otherRead.text();
    assert.equal(otherRead.status, 404);
    assert.equal(otherReadText.includes("PNG"), false);
    assert.equal(otherReadText.includes("SAMPLE"), false);
    assert.equal(otherReadText.includes(storedPng), false);

    const crewAdminRoute = await fetch(`${base}/api/admin/employees/${worker.id}/documents/${ownFile.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(crewAdminRoute.status, 403);
    assert.equal((await crewAdminRoute.text()).includes("SAMPLE"), false);

    const profile = await fetch(`${base}/api/admin/employees/${worker.id}`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    const profileBody = await profile.json();
    assert.equal(profile.status, 200);
    const listed = profileBody.documents.find((doc) => doc.filename === "SAMPLE - NOT A REAL ID.png");
    assert.equal(listed.typeLabel, "Driver's license / State ID");
    assert.match(listed.centralTime, / CT$/);
    assert.equal(JSON.stringify(profileBody.documents).includes(storedPng), false);
    const otherProfile = await fetch(`${base}/api/admin/employees/${other.id}`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    assert.deepEqual((await otherProfile.json()).documents, []);

    const downloadUrl = `/api/admin/employees/${worker.id}/documents/${ownFile.id}`;
    const loggedOut = await fetch(base + downloadUrl);
    assert.equal(loggedOut.status, 401);
    assert.equal((await loggedOut.text()).includes("SAMPLE"), false);

    const file = await fetch(base + downloadUrl, { headers: { Authorization: `Bearer ${admin}` } });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "image/png");
    assert.match(file.headers.get("content-disposition") || "", /^attachment;/);
    assert.match(file.headers.get("content-disposition") || "", /filename="SAMPLE - NOT A REAL ID.png"/);
    assert.equal(file.headers.get("x-content-type-options"), "nosniff");
    assert.equal(file.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), PNG);

    const wrongWorker = await fetch(`${base}/api/admin/employees/${other.id}/documents/${ownFile.id}`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    assert.equal(wrongWorker.status, 404);
    assert.equal((await wrongWorker.text()).includes("SAMPLE"), false);

    const leaked = await fetch(`${base}/uploads/${storedPng}`);
    assert.notEqual(leaked.status, 200);
    assert.equal((await leaked.text()).includes("PNG"), false);

    const removed = await fetch(`${base}/api/documents/${ownFile.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(removed.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worker_documents").get().n, 2);

    const audit = db
      .prepare("SELECT actor, action, target_id, before_json, after_json FROM admin_audit WHERE action = 'employee.document'")
      .all();
    assert.equal(audit.length, 2);
    assert.equal(audit[0].actor, "Mock Test Worker (mock.test.worker)");
    assert.equal(audit[0].target_id, worker.id);
    assert.equal(audit[0].before_json, null);
    const after = JSON.parse(audit.find((row) => JSON.parse(row.after_json).filename === "SAMPLE - NOT A REAL ID.png").after_json);
    assert.equal(after.name, "Mock Test Worker");
    assert.equal(after.documentType, "Driver's license / State ID");
    assert.equal(after.uploadedBy, "Mock Test Worker (mock.test.worker)");
    assert.equal(JSON.stringify(after).includes(storedPng), false);
    assert.equal(JSON.stringify(after).includes("uploads"), false);
    assert.equal(JSON.stringify(after).includes(other.id), false);

    const page = fs.readFileSync(path.join("public", "index.html"), "utf8");
    assert.match(page, /id="documents-heading"/);
    assert.match(page, /Add ID \/ document/);
    assert.match(page, /accept="image\/\*,application\/pdf"/);
    assert.match(page, /capture="environment"/);
    assert.match(page, /Driver's license \/ State ID/);
    const script = fs.readFileSync(path.join("public", "dashboard.js"), "utf8");
    assert.match(script, /worker\.documents/);
    assert.match(script, /data-view-document/);
    assert.match(script, /"Download"/);
  } finally {
    await harness.close();
  }
});

test("oversized and non-file uploads are refused and not stored", async () => {
  const harness = await start({ maxUploadBytes: 64 });
  const { db, base, uploadDir } = harness;
  try {
    await createEmployee(db, { username: "mock.test.worker", name: "Mock Test Worker", pin: "135790" });
    const token = await login(base, "mock.test.worker", "135790");

    const header = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const exact = Buffer.alloc(64, 0x20);
    header.copy(exact);
    const accepted = await upload(base, token, asFile(exact, "exact.png", "image/png"), {
      documentType: "other_id",
    });
    assert.equal(accepted.response.status, 201);
    assert.equal(accepted.data.typeLabel, "Other ID");
    assert.equal(fs.readdirSync(uploadDir).length, 1);

    const bigger = Buffer.alloc(65, 0x20);
    header.copy(bigger);
    const tooBig = await upload(base, token, asFile(bigger, "big.png", "image/png"), { documentType: "other" });
    assert.equal(tooBig.response.status, 413);
    assert.equal(tooBig.data.error, "File must be 15 MB or smaller.");
    assert.equal(fs.readdirSync(uploadDir).length, 1);

    const huge = Buffer.alloc(80 * 1024, 0x61);
    const flooded = await upload(base, token, asFile(huge, "flood.png", "image/png"), { documentType: "other" });
    assert.equal(flooded.response.status, 413);
    assert.equal(fs.readdirSync(uploadDir).length, 1);

    const json = await fetch(`${base}/api/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ file: "nope", documentType: "other" }),
    });
    assert.equal(json.status, 400);
    assert.equal((await json.json()).error, "Upload a file.");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM worker_documents").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'employee.document'").get().n, 1);
  } finally {
    await harness.close();
  }
});
