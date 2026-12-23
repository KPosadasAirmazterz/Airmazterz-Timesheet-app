import fs from "node:fs";
import path from "node:path";
import { adminActor, recordAdminAudit } from "./audit.js";

export const DEFAULT_RETENTION_YEARS = 4;
export const TAX_RECORD_YEARS = 4;
export const I9_AFTER_HIRE_YEARS = 3;
export const I9_AFTER_EXIT_YEARS = 1;
const MIN_YEARS = 1;
const MAX_YEARS = 25;
const SETTING_KEY = "retention_years";
const STORED_DOCUMENT_NAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(docx|xlsx|pdf|jpg|png|gif|webp|doc|xls)$/;

const APPLICATION_FIELDS = [
  "full_name",
  "phone",
  "email",
  "city",
  "state",
  "address1",
  "address2",
  "postal_zip",
  "emergency_name",
  "emergency_relationship",
  "emergency_phone",
  "certifications",
  "position_other",
  "work_history_json",
  "references_json",
];

const PACKET_FIELDS = [
  "signature_name",
  "first_name",
  "middle_initial",
  "last_name",
  "other_last_names",
  "address1",
  "address2",
  "postal_city",
  "postal_state",
  "postal_zip",
  "ssn_ciphertext",
  "dob_ciphertext",
  "filing_status",
  "w4_exempt",
  "step2",
  "step3_children",
  "step3_other_dependents",
  "step3_other_credits_cents",
  "step3_total_cents",
  "step4a_cents",
  "step4b_cents",
  "step4c_cents",
  "citizenship",
  "work_auth_until",
  "i9_document",
  "a_number_ciphertext",
  "i94_ciphertext",
  "passport_ciphertext",
  "passport_country",
  "preparer_first_name",
  "preparer_last_name",
  "preparer_address1",
  "preparer_address2",
  "preparer_city",
  "preparer_state",
  "preparer_zip",
  "preparer_signature",
  "bank_name",
  "routing_ciphertext",
  "account_ciphertext",
  "account_type",
  "emergency_name",
  "emergency_relationship",
  "emergency_phone",
  "w9_business_name",
  "w9_tax_class",
];

const LOCATION_FIELDS = [
  "in_lat",
  "in_lng",
  "in_accuracy",
  "in_reason",
  "out_lat",
  "out_lng",
  "out_accuracy",
  "out_reason",
];

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function laterIso(left, right) {
  if (!left) return right || null;
  if (!right) return left;
  return left > right ? left : right;
}

export function addYears(iso, years) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(Date.UTC(
    date.getUTCFullYear() + years,
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  )).toISOString();
}

/** Later of 3 years after hire or 1 year after termination. Null when neither date exists. */
export function i9EligibleOn(hireDate, terminationDate) {
  return laterIso(
    hireDate ? addYears(hireDate, I9_AFTER_HIRE_YEARS) : null,
    terminationDate ? addYears(terminationDate, I9_AFTER_EXIT_YEARS) : null,
  );
}

export function recordEligibleOn({ anchor, retentionYears, hasI9, hireDate, terminationDate }) {
  if (!anchor) return null;
  const retentionEnd = addYears(anchor, retentionYears);
  if (!hasI9) return retentionEnd;
  return laterIso(retentionEnd, i9EligibleOn(hireDate, terminationDate));
}

function settingFromYears(years, isDefault) {
  return {
    years,
    isDefault,
    taxWarning: years < TAX_RECORD_YEARS,
  };
}

function filled(row, names) {
  const fields = [];
  if (!row) return fields;
  for (const name of names) {
    const value = row[name];
    if (value == null) continue;
    if (typeof value === "string" && value === "") continue;
    fields.push(name);
  }
  return fields;
}

export function getRetention(db) {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = ?").get(SETTING_KEY);
  if (!row) return settingFromYears(DEFAULT_RETENTION_YEARS, true);
  return settingFromYears(Number(row.value), false);
}

function eligibilityFor(anchor, years, hasI9, hireDate, terminationDate) {
  const retentionEnd = addYears(anchor, years);
  const i9Date = hasI9 ? i9EligibleOn(hireDate, terminationDate) : null;
  return {
    eligibleOn: laterIso(retentionEnd, i9Date),
    i9EligibleOn: i9Date,
    i9Governs: Boolean(i9Date && retentionEnd && i9Date > retentionEnd),
  };
}

export function listExpired(db, years = getRetention(db).years, now = new Date()) {
  const today = now.toISOString();
  const records = [];

  const workers = db
    .prepare(
      `SELECT e.id, e.display_name, e.role, e.created_at, e.hired_at, e.deactivated_at,
              p.id AS packet_id
       FROM employees e
       LEFT JOIN new_hire_packets p ON p.employee_id = e.id
       WHERE e.active = 0
         AND e.personal_deleted_at IS NULL
         AND e.deactivated_at IS NOT NULL
       ORDER BY e.deactivated_at, e.id`,
    )
    .all();

  for (const worker of workers) {
    const hasPacket = Boolean(worker.packet_id);
    const hireDate = worker.hired_at || worker.created_at;
    const timing = eligibilityFor(worker.deactivated_at, years, hasPacket, hireDate, worker.deactivated_at);
    if (!timing.eligibleOn || timing.eligibleOn > today) continue;
    records.push({
      id: `employee:${worker.id}`,
      kind: worker.role === "admin" || worker.role === "superadmin" ? "former_admin" : "former_worker",
      name: worker.display_name,
      anchor: worker.deactivated_at,
      anchorKind: "deactivation",
      eligibleOn: timing.eligibleOn,
      hasPacket,
      i9EligibleOn: timing.i9EligibleOn,
      i9Governs: timing.i9Governs,
    });
  }

  const applicants = db
    .prepare(
      `SELECT a.id, a.full_name, a.created_at, p.id AS packet_id
       FROM applications a
       LEFT JOIN new_hire_packets p ON p.application_id = a.id
       WHERE a.personal_deleted_at IS NULL
         AND p.employee_id IS NULL
       ORDER BY a.created_at, a.id`,
    )
    .all();

  for (const applicant of applicants) {
    const hasPacket = Boolean(applicant.packet_id);
    const timing = eligibilityFor(applicant.created_at, years, hasPacket, null, null);
    if (!timing.eligibleOn || timing.eligibleOn > today) continue;
    records.push({
      id: `application:${applicant.id}`,
      kind: "applicant",
      name: applicant.full_name,
      anchor: applicant.created_at,
      anchorKind: "application",
      eligibleOn: timing.eligibleOn,
      hasPacket,
      i9EligibleOn: timing.i9EligibleOn,
      i9Governs: timing.i9Governs,
    });
  }

  records.sort((a, b) => a.eligibleOn.localeCompare(b.eligibleOn) || a.id.localeCompare(b.id));
  return records;
}

export function retentionPage(db, now = new Date()) {
  const setting = getRetention(db);
  return {
    ...setting,
    taxYears: TAX_RECORD_YEARS,
    records: listExpired(db, setting.years, now),
  };
}

export function saveRetentionYears(db, actor, years, now = new Date()) {
  if (typeof years !== "number" || !Number.isInteger(years) || years < MIN_YEARS || years > MAX_YEARS) {
    fail(400, "Enter a whole number of years from 1 to 25.");
  }
  const current = getRetention(db);
  db.transaction(() => {
    db.prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(SETTING_KEY, String(years), now.toISOString());
    recordAdminAudit(db, {
      actor: adminActor(actor),
      action: "retention.save",
      targetType: "setting",
      targetId: SETTING_KEY,
      before: { years: current.years },
      after: { years },
      now,
    });
  })();
  return retentionPage(db, now);
}

function documentFile(uploadDir, storedName) {
  if (!uploadDir || !STORED_DOCUMENT_NAME.test(storedName)) return null;
  const root = path.resolve(uploadDir);
  const full = path.resolve(root, storedName);
  if (path.dirname(full) !== root) return null;
  return full;
}

function remember(bucket, id, fields) {
  if (!fields.length) return;
  bucket.ids.push(id);
  bucket.fields.push(...fields);
}

function clearApplication(db, applicationId, now, bucket) {
  const row = db.prepare("SELECT * FROM applications WHERE id = ?").get(applicationId);
  if (!row || row.personal_deleted_at) return;
  remember(bucket, `applications:${row.id}`, filled(row, APPLICATION_FIELDS));
  db.prepare(
    `UPDATE applications SET
       full_name = 'Removed applicant',
       phone = '',
       email = '',
       city = '',
       state = '',
       address1 = '',
       address2 = '',
       postal_zip = '',
       emergency_name = '',
       emergency_relationship = '',
       emergency_phone = '',
       certifications = '',
       position_other = '',
       work_history_json = '[]',
       references_json = '[]',
       personal_deleted_at = ?
     WHERE id = ?`,
  ).run(now.toISOString(), row.id);

  const packet = db.prepare("SELECT * FROM new_hire_packets WHERE application_id = ?").get(applicationId);
  if (packet) {
    remember(bucket, `new_hire_packets:${packet.id}`, filled(packet, PACKET_FIELDS));
    db.prepare("DELETE FROM new_hire_packets WHERE id = ?").run(packet.id);
  }

  const links = db.prepare("SELECT id, token_hash, created_by FROM new_hire_links WHERE application_id = ?").all(applicationId);
  for (const link of links) remember(bucket, `new_hire_links:${link.id}`, filled(link, ["token_hash", "created_by"]));
  if (links.length) db.prepare("DELETE FROM new_hire_links WHERE application_id = ?").run(applicationId);
}

function clearWorkerSide(db, employee, now, bucket, uploadDir) {
  const attempts = db
    .prepare("SELECT id, username, user_agent FROM login_attempts WHERE employee_id = ? OR username = ?")
    .all(employee.id, employee.username);
  for (const attempt of attempts) {
    remember(bucket, `login_attempts:${attempt.id}`, filled(attempt, ["username", "user_agent"]));
  }
  if (attempts.length) {
    db.prepare("DELETE FROM login_attempts WHERE employee_id = ? OR username = ?").run(employee.id, employee.username);
  }

  const passkeys = db
    .prepare("SELECT id, credential_id, public_key, device_label FROM passkeys WHERE employee_id = ?")
    .all(employee.id);
  for (const passkey of passkeys) {
    remember(bucket, `passkeys:${passkey.id}`, filled(passkey, ["credential_id", "public_key", "device_label"]));
  }
  if (passkeys.length) db.prepare("DELETE FROM passkeys WHERE employee_id = ?").run(employee.id);

  const challenges = db
    .prepare("SELECT id, challenge FROM webauthn_challenges WHERE employee_id = ?")
    .all(employee.id);
  for (const challenge of challenges) {
    remember(bucket, `webauthn_challenges:${challenge.id}`, filled(challenge, ["challenge"]));
  }
  if (challenges.length) db.prepare("DELETE FROM webauthn_challenges WHERE employee_id = ?").run(employee.id);

  const sessions = db.prepare("SELECT id, token_hash FROM sessions WHERE employee_id = ?").all(employee.id);
  for (const session of sessions) remember(bucket, `sessions:${session.id}`, filled(session, ["token_hash"]));
  if (sessions.length) db.prepare("DELETE FROM sessions WHERE employee_id = ?").run(employee.id);

  const lock = db
    .prepare("SELECT subject_key FROM lockouts WHERE subject_type = 'account' AND subject_key = ?")
    .get(employee.username);
  if (lock) {
    bucket.fields.push("subject_key");
    db.prepare("DELETE FROM lockouts WHERE subject_type = 'account' AND subject_key = ?").run(employee.username);
  }

  const punches = db
    .prepare(
      `SELECT id, in_lat, in_lng, in_accuracy, in_reason, out_lat, out_lng, out_accuracy, out_reason
       FROM punches WHERE employee_id = ?`,
    )
    .all(employee.id);
  let clearLocations = false;
  for (const punch of punches) {
    const fields = filled(punch, LOCATION_FIELDS);
    if (!fields.length) continue;
    clearLocations = true;
    remember(bucket, `punches:${punch.id}`, fields);
  }
  if (clearLocations) {
    db.prepare(
      `UPDATE punches SET
         in_lat = NULL, in_lng = NULL, in_accuracy = NULL, in_reason = NULL,
         out_lat = NULL, out_lng = NULL, out_accuracy = NULL, out_reason = NULL
       WHERE employee_id = ?`,
    ).run(employee.id);
  }

  const sheets = db
    .prepare("SELECT id, signature, notes, approved_at FROM timesheets WHERE employee_id = ?")
    .all(employee.id);
  let clearSheets = false;
  for (const sheet of sheets) {
    if (sheet.approved_at) continue;
    const fields = filled(sheet, ["signature", "notes"]);
    if (!fields.length) continue;
    clearSheets = true;
    remember(bucket, `timesheets:${sheet.id}`, fields);
  }
  if (clearSheets) {
    db.prepare(
      "UPDATE timesheets SET signature = '', notes = '' WHERE employee_id = ? AND approved_at IS NULL",
    ).run(employee.id);
  }

  const flags = db.prepare("SELECT id, note FROM timesheet_flags WHERE employee_id = ?").all(employee.id);
  let clearFlags = false;
  for (const flag of flags) {
    const fields = filled(flag, ["note"]);
    if (!fields.length) continue;
    clearFlags = true;
    remember(bucket, `timesheet_flags:${flag.id}`, fields);
  }
  if (clearFlags) db.prepare("UPDATE timesheet_flags SET note = '' WHERE employee_id = ?").run(employee.id);

  const documents = db
    .prepare(
      `SELECT id, document_type, stored_name, original_name, content_type
       FROM worker_documents WHERE employee_id = ?`,
    )
    .all(employee.id);
  for (const document of documents) {
    remember(
      bucket,
      `worker_documents:${document.id}`,
      filled(document, ["document_type", "stored_name", "original_name", "content_type"]),
    );
    const file = documentFile(uploadDir, document.stored_name);
    if (file) bucket.files.push(file);
  }
  if (documents.length) db.prepare("DELETE FROM worker_documents WHERE employee_id = ?").run(employee.id);
  const w9 = db.prepare("SELECT tin_ciphertext FROM contractor_w9 WHERE employee_id = ?").get(employee.id);
  if (w9?.tin_ciphertext) {
    remember(bucket, `contractor_w9:${employee.id}`, ["tin_ciphertext", "signature_png_ciphertext"]);
    db.prepare("DELETE FROM contractor_w9 WHERE employee_id = ?").run(employee.id);
  }

  remember(
    bucket,
    `employees:${employee.id}`,
    filled(employee, ["display_name", "username", "password_hash", "ssn_last4_ciphertext", "first_name", "last_name"]),
  );
  const retiredName = `removed${employee.id.replace(/-/g, "").slice(0, 12)}`;
  const retiredLabel = employee.role === "admin" || employee.role === "superadmin" ? "Former admin" : "Former worker";
  db.prepare(
    `UPDATE employees SET
       display_name = ?,
       username = ?,
       password_hash = 'removed',
       pin_ciphertext = NULL,
       ssn_last4_ciphertext = NULL,
       first_name = NULL,
       last_name = NULL,
       personal_deleted_at = ?
     WHERE id = ?`,
  ).run(retiredLabel, retiredName, now.toISOString(), employee.id);
  db.prepare("UPDATE signup_notices SET phone = '' WHERE employee_id = ?").run(employee.id);
}

function purgeOne(db, actor, record, now, uploadDir) {
  const bucket = { ids: [], fields: [], files: [] };
  if (record.kind === "applicant") {
    const applicationId = record.id.slice("application:".length);
    clearApplication(db, applicationId, now, bucket);
  } else {
    const employeeId = record.id.slice("employee:".length);
    const employee = db.prepare("SELECT * FROM employees WHERE id = ?").get(employeeId);
    if (!employee || employee.personal_deleted_at) {
      return { id: record.id, recordIds: "", fields: [], files: [] };
    }
    const packet = db.prepare("SELECT application_id FROM new_hire_packets WHERE employee_id = ?").get(employeeId);
    if (packet) clearApplication(db, packet.application_id, now, bucket);
    clearWorkerSide(db, employee, now, bucket, uploadDir);
  }

  const fields = [...new Set(bucket.fields)].sort();
  const recordIds = bucket.ids.join(", ");
  recordAdminAudit(db, {
    actor: adminActor(actor),
    action: "retention.delete",
    targetType: record.kind === "applicant" ? "application" : "employee",
    targetId: record.id.includes(":") ? record.id.split(":")[1] : record.id,
    before: null,
    after: { recordIds, fields: fields.join(", ") },
    now,
  });
  return { id: record.id, recordIds, fields, files: bucket.files };
}

export function deleteExpiredRecords(db, actor, body, now = new Date(), uploadDir = null) {
  if (!body || body.confirm !== true) {
    fail(400, "Confirm the deletion before expired records are removed.");
  }
  const expired = listExpired(db, getRetention(db).years, now);
  let chosen = expired;
  if (body.recordId != null) {
    if (typeof body.recordId !== "string" || !/^(application|employee):[0-9a-fA-F-]{36}$/.test(body.recordId)) {
      fail(400, "Choose a record to delete.");
    }
    chosen = expired.filter((record) => record.id === body.recordId);
    if (!chosen.length) fail(400, "That record is not past the retention period.");
  }

  const results = [];
  const files = [];
  db.transaction(() => {
    for (const record of chosen) {
      const purged = purgeOne(db, actor, record, now, uploadDir);
      files.push(...purged.files);
      results.push({ id: purged.id, recordIds: purged.recordIds, fields: purged.fields });
    }
  })();
  for (const file of files) {
    try {
      fs.unlinkSync(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return { deleted: results.length, records: results };
}
