import bcrypt from "bcryptjs";
import { BCRYPT_COST, assertCredential } from "./accounts.js";
import { adminActor, recordAdminAudit } from "./audit.js";
import {
  dummyPasswordHash,
  lockoutResult,
  noteCredentialAttempt,
  rejectIfLocked,
  verifyStoredSecret,
} from "./auth.js";
import { addPinNotice } from "./mailbox.js";
import { NOT_VIEWABLE, newPinError, openPin, sealPin } from "./pin-store.js";
import { foremanAccountKey, PORTAL_SCOPE } from "./portal.js";

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function revealStored(db, viewer, spec, now) {
  let pin = null;
  if (spec.ciphertext) {
    try {
      pin = openPin(spec.ciphertext);
    } catch {
      pin = null;
    }
  }
  recordAdminAudit(db, {
    actor: adminActor(viewer),
    action: "pin.reveal",
    targetType: spec.targetType,
    targetId: spec.targetId,
    before: null,
    after: {
      name: spec.name,
      role: spec.role,
      company: spec.company,
      viewable: Boolean(pin),
    },
    now,
  });
  if (!pin) return { viewable: false, message: NOT_VIEWABLE };
  return { viewable: true, pin };
}

export function revealWorkerPin(db, viewer, employeeId, now = new Date()) {
  const row = db
    .prepare(
      `SELECT e.id, e.display_name, e.role, e.pin_ciphertext, c.name AS company_name
       FROM employees e
       LEFT JOIN companies c ON c.id = e.company_id
       WHERE e.id = ?`,
    )
    .get(employeeId);
  if (!row || row.role !== "employee") throw fail(404, "Worker not found.");
  return revealStored(
    db,
    viewer,
    {
      targetType: "employee",
      targetId: row.id,
      name: row.display_name,
      role: "Worker",
      company: row.company_name || "No company",
      ciphertext: row.pin_ciphertext,
    },
    now,
  );
}

export function revealCompanyPin(db, viewer, companyId, now = new Date()) {
  const row = db
    .prepare("SELECT id, name, portal_pin_ciphertext FROM companies WHERE id = ?")
    .get(companyId);
  if (!row) throw fail(404, "Company not found.");
  return revealStored(
    db,
    viewer,
    {
      targetType: "company",
      targetId: row.id,
      name: row.name,
      role: "Company login",
      company: row.name,
      ciphertext: row.portal_pin_ciphertext,
    },
    now,
  );
}

export function revealForemanPin(db, viewer, companyId, foremanId, now = new Date()) {
  const row = db
    .prepare(
      `SELECT f.id, f.name, f.pin_ciphertext, c.name AS company_name
       FROM company_foremen f
       JOIN companies c ON c.id = f.company_id
       WHERE f.id = ? AND f.company_id = ?`,
    )
    .get(foremanId, companyId);
  if (!row) throw fail(404, "Foreman not found.");
  return revealStored(
    db,
    viewer,
    {
      targetType: "foreman",
      targetId: row.id,
      name: row.name,
      role: "Foreman",
      company: row.company_name,
      ciphertext: row.pin_ciphertext,
    },
    now,
  );
}

function pinChangeResult(current, body) {
  const newPin = body?.newPin;
  const repeatPin = body?.repeatPin;
  if (typeof newPin !== "string" || typeof repeatPin !== "string" || newPin !== repeatPin) {
    return { status: 400, body: { error: "New PIN and repeat PIN do not match." } };
  }
  const problem = newPinError(newPin, current);
  if (problem) return { status: 400, body: { error: problem } };
  return null;
}

async function wrongCurrent(db, req, { username, employeeId, now, scope }) {
  const lockedUntil = noteCredentialAttempt(db, req, {
    username,
    employeeId,
    success: false,
    now,
    scope,
  });
  if (lockedUntil) return lockoutResult(lockedUntil, now);
  return { status: 400, body: { error: "Current PIN is wrong." } };
}

export async function changeWorkerPin(db, req, body, now = new Date()) {
  const row = db
    .prepare(
      `SELECT e.id, e.username, e.display_name, e.password_hash, e.role, e.active, c.name AS company_name
       FROM employees e
       LEFT JOIN companies c ON c.id = e.company_id
       WHERE e.id = ?`,
    )
    .get(req.employee?.id);
  if (!row || row.role !== "employee" || row.active !== 1) {
    return { status: 403, body: { error: "Worker login required." } };
  }
  const locked = rejectIfLocked(db, req, row.username, now);
  if (locked) return locked;
  const current = typeof body?.currentPin === "string" ? body.currentPin : "";
  const verdict = await verifyStoredSecret(current, row.password_hash || (await dummyPasswordHash()));
  if (!row.password_hash || !verdict.ok) return wrongCurrent(db, req, { username: row.username, employeeId: row.id, now });
  const rejected = pinChangeResult(current, body);
  if (rejected) return rejected;
  const passwordHash = await bcrypt.hash(body.newPin, BCRYPT_COST);
  const ciphertext = sealPin(body.newPin);
  const companyName = row.company_name || "No company";
  db.transaction(() => {
    const changed = db
      .prepare(
        "UPDATE employees SET password_hash = ?, pin_ciphertext = ? WHERE id = ? AND role = 'employee' AND active = 1",
      )
      .run(passwordHash, ciphertext, row.id);
    if (changed.changes !== 1) throw fail(409, "Could not change the PIN.");
    addPinNotice(db, {
      name: row.display_name,
      role: "Worker",
      companyName,
      pinCiphertext: ciphertext,
      createdAt: now.toISOString(),
    });
    recordAdminAudit(db, {
      actor: adminActor({ name: row.display_name, username: row.username }),
      action: "pin.change",
      targetType: "employee",
      targetId: row.id,
      before: null,
      after: { name: row.display_name, role: "Worker", company: companyName },
      now,
    });
    noteCredentialAttempt(db, req, {
      username: row.username,
      employeeId: row.id,
      success: true,
      now,
    });
  })();
  return { status: 200, body: { ok: true, message: "PIN changed." } };
}

export async function changePortalPin(db, req, body, now = new Date()) {
  if (req.company?.foreman) return changeForemanOwnPin(db, req, body, now);
  return changeCompanyOwnPin(db, req, body, now);
}

async function changeCompanyOwnPin(db, req, body, now) {
  const company = req.company;
  const row = company
    ? db
        .prepare("SELECT id, name, portal_username, portal_pin_hash, portal_active FROM companies WHERE id = ?")
        .get(company.id)
    : null;
  if (!row || row.portal_active !== 1 || !row.portal_username) {
    return { status: 403, body: { error: "Company login required." } };
  }
  const locked = rejectIfLocked(db, req, row.portal_username, now, PORTAL_SCOPE);
  if (locked) return locked;
  const current = typeof body?.currentPin === "string" ? body.currentPin : "";
  const verdict = await verifyStoredSecret(current, row.portal_pin_hash || (await dummyPasswordHash()));
  if (!row.portal_pin_hash || !verdict.ok) {
    return wrongCurrent(db, req, { username: row.portal_username, now, scope: PORTAL_SCOPE });
  }
  const rejected = pinChangeResult(current, body);
  if (rejected) return rejected;
  const pinHash = await bcrypt.hash(body.newPin, BCRYPT_COST);
  const ciphertext = sealPin(body.newPin);
  db.transaction(() => {
    const changed = db
      .prepare("UPDATE companies SET portal_pin_hash = ?, portal_pin_ciphertext = ?, updated_at = ? WHERE id = ? AND portal_active = 1")
      .run(pinHash, ciphertext, now.toISOString(), row.id);
    if (changed.changes !== 1) throw fail(409, "Could not change the PIN.");
    addPinNotice(db, {
      name: row.name,
      role: "Company login",
      companyName: row.name,
      pinCiphertext: ciphertext,
      createdAt: now.toISOString(),
    });
    recordAdminAudit(db, {
      actor: row.name,
      action: "pin.change",
      targetType: "company",
      targetId: row.id,
      before: null,
      after: { name: row.name, role: "Company login", company: row.name },
      now,
    });
    noteCredentialAttempt(db, req, {
      username: row.portal_username,
      success: true,
      now,
      scope: PORTAL_SCOPE,
    });
  })();
  return { status: 200, body: { ok: true, message: "PIN changed." } };
}

async function changeForemanOwnPin(db, req, body, now) {
  const company = req.company;
  const row = company?.foreman
    ? db
        .prepare(
          `SELECT f.id, f.name, f.pin_hash, f.active, c.id AS company_id, c.name AS company_name,
                  c.portal_username, c.portal_active
           FROM company_foremen f
           JOIN companies c ON c.id = f.company_id
           WHERE f.id = ? AND f.company_id = ?`,
        )
        .get(company.foreman.id, company.id)
    : null;
  if (!row || row.active !== 1 || row.portal_active !== 1 || !row.portal_username) {
    return { status: 403, body: { error: "Company login required." } };
  }
  const account = foremanAccountKey(row.portal_username, row.name);
  const locked = rejectIfLocked(db, req, account, now, PORTAL_SCOPE);
  if (locked) return locked;
  const current = typeof body?.currentPin === "string" ? body.currentPin : "";
  const verdict = await verifyStoredSecret(current, row.pin_hash || (await dummyPasswordHash()));
  if (!row.pin_hash || !verdict.ok) return wrongCurrent(db, req, { username: account, now, scope: PORTAL_SCOPE });
  const rejected = pinChangeResult(current, body);
  if (rejected) return rejected;
  const pinHash = await bcrypt.hash(body.newPin, BCRYPT_COST);
  const ciphertext = sealPin(body.newPin);
  db.transaction(() => {
    const changed = db
      .prepare("UPDATE company_foremen SET pin_hash = ?, pin_ciphertext = ?, updated_at = ? WHERE id = ? AND active = 1")
      .run(pinHash, ciphertext, now.toISOString(), row.id);
    if (changed.changes !== 1) throw fail(409, "Could not change the PIN.");
    addPinNotice(db, {
      name: row.name,
      role: "Foreman",
      companyName: row.company_name,
      pinCiphertext: ciphertext,
      createdAt: now.toISOString(),
    });
    recordAdminAudit(db, {
      actor: `${row.name} (${row.company_name})`,
      action: "pin.change",
      targetType: "foreman",
      targetId: row.id,
      before: null,
      after: { name: row.name, role: "Foreman", company: row.company_name },
      now,
    });
    noteCredentialAttempt(db, req, {
      username: account,
      success: true,
      now,
      scope: PORTAL_SCOPE,
    });
  })();
  return { status: 200, body: { ok: true, message: "PIN changed." } };
}

export async function setWorkerPin(db, viewer, employeeId, pin) {
  try {
    assertCredential("employee", pin);
  } catch (error) {
    throw fail(400, error.message);
  }
  const row = db
    .prepare("SELECT id, username, display_name, role, active FROM employees WHERE id = ?")
    .get(employeeId);
  if (!row || row.role !== "employee") throw fail(404, "Worker not found.");
  if (row.active !== 1) throw fail(400, "That worker is deactivated.");
  const passwordHash = await bcrypt.hash(pin, BCRYPT_COST);
  const ciphertext = sealPin(pin);
  const now = new Date();
  db.transaction(() => {
    const changed = db
      .prepare(
        "UPDATE employees SET password_hash = ?, pin_ciphertext = ? WHERE id = ? AND role = 'employee' AND active = 1",
      )
      .run(passwordHash, ciphertext, row.id);
    if (changed.changes !== 1) throw fail(409, "Could not change the PIN.");
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: "employee.pin",
      targetType: "employee",
      targetId: row.id,
      before: null,
      after: { name: row.display_name, credential: "updated" },
      now,
    });
  })();
  return { id: row.id, name: row.display_name };
}
