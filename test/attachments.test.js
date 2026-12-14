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
} from "../server/attachments.js";
import { createCompany } from "../server/companies.js";
import { openDatabase } from "../server/db.js";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "airmaz-files-"));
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

async function upload(base, url, token, file) {
  const body = new FormData();
  body.append("file", file);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(base + url, { method: "POST", headers, body });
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
  assert.equal(safeOriginalName("../../ZZ Contract.pdf", ".pdf"), "ZZ Contract.pdf");
  assert.equal(safeOriginalName("..\\..\\secret.pdf", ".pdf"), "secret.pdf");
  assert.equal(safeOriginalName("signed proposal.pdf", ".pdf"), "signed proposal.pdf");
  assert.equal(safeOriginalName("José Contract.pdf", ".pdf"), "José Contract.pdf");
  assert.match(contentDispositionAttachment("signed proposal.pdf"), /^attachment;/);
  assert.match(contentDispositionAttachment("signed proposal.pdf"), /filename="signed proposal.pdf"/);
});

test("allowlist accepts pdf, images, and office files and rejects mismatches", () => {
  assert.equal(classifyUpload("a.PDF", "application/pdf", Buffer.from("%PDF-1.4\n"))?.ext, ".pdf");
  assert.equal(classifyUpload("a.jpeg", "image/jpeg", Buffer.from([0xff, 0xd8, 0xff, 0x00]))?.ext, ".jpg");
  assert.equal(classifyUpload("a.jpg", "image/jpg", Buffer.from([0xff, 0xd8, 0xff, 0x00]))?.ext, ".jpg");
  assert.equal(
    classifyUpload("a.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.ext,
    ".png",
  );
  assert.equal(classifyUpload("a.gif", "image/gif", Buffer.from("GIF89a"))?.ext, ".gif");
  const webp = Buffer.alloc(12);
  webp.write("RIFF", 0);
  webp.write("WEBP", 8);
  assert.equal(classifyUpload("a.webp", "image/webp", webp)?.ext, ".webp");
  const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  assert.equal(classifyUpload("a.doc", "application/msword", ole)?.ext, ".doc");
  assert.equal(classifyUpload("a.xls", "application/vnd.ms-excel", ole)?.ext, ".xls");
  const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("word/document.xml")]);
  const xlsx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("xl/workbook.xml")]);
  assert.equal(
    classifyUpload("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", docx)?.ext,
    ".docx",
  );
  assert.equal(
    classifyUpload("a.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx)?.ext,
    ".xlsx",
  );
  assert.equal(
    classifyUpload("a.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx),
    null,
  );
  assert.equal(classifyUpload("note.pdf", "application/pdf", Buffer.from("<html></html>")), null);
  assert.equal(classifyUpload("virus.exe", "application/pdf", Buffer.from("%PDF-1.4\n")), null);
  assert.equal(classifyUpload("note.pdf", "application/octet-stream", Buffer.from("%PDF-1.4\n")), null);
  assert.equal(classifyUpload("note.pdf", "text/html", Buffer.from("%PDF-1.4\n")), null);
});

test("an admin can upload, list, and download a company file; other callers get nothing", async () => {
  const harness = await start();
  const { db, base, uploadDir } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    await createEmployee(db, { username: "zz.crew", name: "ZZ Crew", pin: "246810" });
    const company = createCompany(db, { name: "ZZ Test Co", ownerId: admin.id }, "ZZ Admin (zz.admin)");
    const other = createCompany(db, { name: "ZZ Other Co", ownerId: admin.id }, "ZZ Admin (zz.admin)");
    const token = await login(base, "zz.admin", "correct-horse");
    const crew = await login(base, "zz.crew", "246810");
    const uploadUrl = `/api/admin/companies/${company.id}/attachments`;

    const before = await fetch(`${base}/api/admin/companies?scope=all`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const beforeBody = await before.json();
    const listedBefore = beforeBody.companies.find((row) => row.id === company.id);
    assert.deepEqual(listedBefore.attachments, []);

    const anon = await upload(base, uploadUrl, "", asFile(PDF, "signed proposal.pdf", "application/pdf"));
    assert.equal(anon.response.status, 401);
    assert.equal(anon.text.includes("%PDF"), false);
    assert.equal(anon.text.includes("signed proposal"), false);

    const denied = await upload(base, uploadUrl, crew, asFile(PDF, "signed proposal.pdf", "application/pdf"));
    assert.equal(denied.response.status, 403);
    assert.equal(denied.data.error, "Administrator login required.");
    assert.equal(denied.text.includes("%PDF"), false);
    assert.equal(fs.existsSync(uploadDir), false);

    const badType = await upload(base, uploadUrl, token, asFile(Buffer.from("<html></html>"), "note.pdf", "application/pdf"));
    assert.equal(badType.response.status, 400);
    assert.match(badType.data.error, /PDF, image, Word, or Excel/);

    const saved = await upload(base, uploadUrl, token, asFile(PDF, "signed proposal.pdf", "application/pdf"));
    assert.equal(saved.response.status, 201);
    assert.equal(saved.data.filename, "signed proposal.pdf");
    assert.equal(saved.data.contentType, "application/pdf");
    assert.equal(saved.data.uploadedBy, "ZZ Admin (zz.admin)");
    assert.match(saved.data.centralTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} CT$/);
    assert.equal(saved.data.storedName, undefined);

    const sneaky = await upload(base, uploadUrl, token, asFile(PDF, "../../ZZ Contract.pdf", "application/pdf"));
    assert.equal(sneaky.response.status, 201);
    assert.equal(sneaky.data.filename, "ZZ Contract.pdf");

    const names = fs.readdirSync(uploadDir).sort();
    assert.equal(names.length, 2);
    for (const name of names) {
      assert.match(name, /^[0-9a-f-]{36}\.pdf$/);
      assert.equal(name.includes("proposal"), false);
      assert.equal(name.includes("Contract"), false);
      assert.equal(name.includes(".."), false);
    }
    const storedProposal = names.find((name) => {
      const row = db.prepare("SELECT original_name FROM company_attachments WHERE stored_name = ?").get(name);
      return row.original_name === "signed proposal.pdf";
    });
    assert.deepEqual(fs.readFileSync(path.join(uploadDir, storedProposal)), PDF);

    const page = await fetch(`${base}/api/admin/companies?scope=mine`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = await page.json();
    const card = body.companies.find((row) => row.name === "ZZ Test Co");
    const otherCard = body.companies.find((row) => row.name === "ZZ Other Co");
    assert.deepEqual(otherCard.attachments, []);
    const proposal = card.attachments.find((file) => file.filename === "signed proposal.pdf");
    const contract = card.attachments.find((file) => file.filename === "ZZ Contract.pdf");
    assert.ok(proposal);
    assert.equal(proposal.uploadedBy, "ZZ Admin (zz.admin)");
    assert.match(proposal.centralTime, / CT$/);
    assert.equal(JSON.stringify(card.attachments).includes(storedProposal), false);
    assert.equal(Object.hasOwn(proposal, "storedName"), false);

    const downloadUrl = `/api/admin/companies/${company.id}/attachments/${proposal.id}`;
    const loggedOut = await fetch(base + downloadUrl);
    assert.equal(loggedOut.status, 401);
    const loggedOutText = await loggedOut.text();
    assert.equal(loggedOutText.includes("%PDF"), false);
    assert.equal(loggedOutText.includes("signed proposal"), false);

    const crewGet = await fetch(base + downloadUrl, { headers: { Authorization: `Bearer ${crew}` } });
    assert.equal(crewGet.status, 403);
    const crewText = await crewGet.text();
    assert.equal(crewText.includes("%PDF"), false);
    assert.equal(crewText.includes("signed proposal"), false);
    assert.equal(crewText.includes(storedProposal), false);

    const file = await fetch(base + downloadUrl, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    assert.match(file.headers.get("content-disposition") || "", /^attachment;/);
    assert.match(file.headers.get("content-disposition") || "", /filename="signed proposal.pdf"/);
    assert.equal(file.headers.get("x-content-type-options"), "nosniff");
    assert.equal(file.headers.get("cache-control"), "no-store");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), PDF);

    const leaked = await fetch(`${base}/uploads/${storedProposal}`);
    assert.notEqual(leaked.status, 200);
    assert.equal((await leaked.text()).includes("%PDF"), false);

    const wrongCompany = await fetch(`${base}/api/admin/companies/${other.id}/attachments/${proposal.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(wrongCompany.status, 404);
    assert.equal((await wrongCompany.text()).includes("%PDF"), false);

    const audit = db
      .prepare("SELECT actor, action, target_id, before_json, after_json FROM admin_audit WHERE action = 'company.attachment'")
      .all();
    assert.equal(audit.length, 2);
    assert.equal(audit[0].actor, "ZZ Admin (zz.admin)");
    assert.equal(audit[0].target_id, company.id);
    assert.equal(audit[0].before_json, null);
    const after = JSON.parse(audit.find((row) => JSON.parse(row.after_json).filename === "signed proposal.pdf").after_json);
    assert.equal(after.name, "ZZ Test Co");
    assert.equal(after.filename, "signed proposal.pdf");
    assert.equal(after.uploadedBy, "ZZ Admin (zz.admin)");
    assert.equal(JSON.stringify(after).includes(storedProposal), false);
    assert.equal(JSON.stringify(after).includes("uploads"), false);

    fs.rmSync(path.join(uploadDir, db.prepare("SELECT stored_name FROM company_attachments WHERE id = ?").get(contract.id).stored_name));
    const missing = await fetch(`${base}/api/admin/companies/${company.id}/attachments/${contract.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(missing.status, 404);
    const missingBody = await missing.json();
    assert.equal(missingBody.error, "File not found.");

    const script = await fetch(`${base}/dashboard.js`);
    const source = await script.text();
    assert.match(source, /attachment-form/);
    assert.match(source, /"Upload"/);
    assert.match(source, /"Open"/);
    assert.match(source, /"Download"/);
  } finally {
    await harness.close();
  }
});

test("oversized and non-file uploads are refused and not stored", async () => {
  const harness = await start({ maxUploadBytes: 64 });
  const { db, base, uploadDir } = harness;
  try {
    const admin = await createEmployee(db, {
      username: "zz.admin",
      name: "ZZ Admin",
      pin: "correct-horse",
      role: "admin",
    });
    const company = createCompany(db, { name: "ZZ Test Co", ownerId: admin.id }, "ZZ Admin (zz.admin)");
    const token = await login(base, "zz.admin", "correct-horse");
    const uploadUrl = `/api/admin/companies/${company.id}/attachments`;

    const header = Buffer.from("%PDF-1.4\n");
    const exact = Buffer.alloc(64, 0x20);
    header.copy(exact);
    const accepted = await upload(base, uploadUrl, token, asFile(exact, "exact.pdf", "application/pdf"));
    assert.equal(accepted.response.status, 201);
    assert.equal(fs.readdirSync(uploadDir).length, 1);

    const bigger = Buffer.alloc(65, 0x20);
    header.copy(bigger);
    const tooBig = await upload(base, uploadUrl, token, asFile(bigger, "big.pdf", "application/pdf"));
    assert.equal(tooBig.response.status, 413);
    assert.equal(tooBig.data.error, "File must be 15 MB or smaller.");
    assert.equal(fs.readdirSync(uploadDir).length, 1);

    const huge = Buffer.alloc(80 * 1024, 0x61);
    const flooded = await upload(base, uploadUrl, token, asFile(huge, "flood.pdf", "application/pdf"));
    assert.equal(flooded.response.status, 413);
    assert.equal(fs.readdirSync(uploadDir).length, 1);

    const json = await fetch(base + uploadUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ file: "nope" }),
    });
    assert.equal(json.status, 400);
    assert.equal((await json.json()).error, "Upload a file.");

    const missing = await upload(
      base,
      `/api/admin/companies/not-a-company/attachments`,
      token,
      asFile(exact, "exact.pdf", "application/pdf"),
    );
    assert.equal(missing.response.status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM company_attachments").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'company.attachment'").get().n, 1);
  } finally {
    await harness.close();
  }
});
