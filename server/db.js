import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { centralStamp } from "./audit.js";
import { SUPER_ADMIN_USERNAME } from "./roles.js";
import { backfillSiteTimeZones } from "./timezone.js";
import { rebucketSaturdayWeeks } from "./week-rebucket.js";

const serverDir = path.dirname(fileURLToPath(import.meta.url));

export function defaultDbPath() {
  return path.join(serverDir, "..", "data", "airmazterz.sqlite");
}

export function openDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 3000");
  if (dbPath !== ":memory:") db.pragma("journal_mode = WAL");
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('employee', 'admin', 'superadmin')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS login_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL,
      employee_id TEXT,
      client_key TEXT NOT NULL,
      success INTEGER NOT NULL CHECK (success IN (0, 1)),
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS login_attempts_username ON login_attempts (username, created_at);
    CREATE INDEX IF NOT EXISTS login_attempts_client ON login_attempts (client_key, created_at);

    CREATE TABLE IF NOT EXISTS lockouts (
      subject_type TEXT NOT NULL CHECK (subject_type IN ('account', 'client')),
      subject_key TEXT NOT NULL,
      locked_until TEXT NOT NULL,
      PRIMARY KEY (subject_type, subject_key)
    );

    CREATE TABLE IF NOT EXISTS punches (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      clock_in_at TEXT NOT NULL,
      clock_out_at TEXT,
      hours REAL,
      in_status TEXT NOT NULL CHECK (in_status IN ('captured', 'no_location')),
      in_reason TEXT,
      in_lat REAL,
      in_lng REAL,
      in_accuracy REAL,
      in_captured_at TEXT,
      out_status TEXT CHECK (out_status IS NULL OR out_status IN ('captured', 'no_location')),
      out_reason TEXT,
      out_lat REAL,
      out_lng REAL,
      out_accuracy REAL,
      out_captured_at TEXT,
      original_clock_in_at TEXT,
      original_clock_out_at TEXT,
      correction_reason TEXT,
      corrected_at TEXT,
      corrected_by TEXT
    );

    CREATE INDEX IF NOT EXISTS punches_employee ON punches (employee_id, clock_in_at);

    CREATE TABLE IF NOT EXISTS timesheets (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      week_ending TEXT NOT NULL,
      foreman TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL,
      signature_date TEXT NOT NULL,
      date_submitted TEXT NOT NULL,
      regular_hours REAL NOT NULL,
      overtime_hours REAL NOT NULL,
      total_hours REAL NOT NULL,
      days_json TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      UNIQUE (employee_id, project_id, week_ending)
    );

    CREATE TABLE IF NOT EXISTS pay_rates (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      hourly_rate REAL NOT NULL,
      effective_date TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS lunch_settings (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      minutes INTEGER NOT NULL,
      effective_date TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_tokens (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      created_by TEXT REFERENCES employees(id),
      revoked_by TEXT REFERENCES employees(id)
    );

    CREATE TABLE IF NOT EXISTS agent_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      central_time TEXT NOT NULL,
      token_id TEXT,
      token_label TEXT,
      command TEXT,
      args_json TEXT,
      result TEXT NOT NULL CHECK (result IN ('ok', 'error')),
      message TEXT
    );

    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      contact_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      owner_id TEXT NOT NULL REFERENCES employees(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS companies_owner ON companies (owner_id);

    CREATE TABLE IF NOT EXISTS company_attachments (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      stored_name TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      uploaded_by TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      central_time TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS company_attachments_company ON company_attachments (company_id, uploaded_at);

    CREATE TABLE IF NOT EXISTS admin_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      central_time TEXT NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT,
      before_json TEXT,
      after_json TEXT
    );

    CREATE TRIGGER IF NOT EXISTS admin_audit_no_update
    BEFORE UPDATE ON admin_audit
    BEGIN
      SELECT RAISE(ABORT, 'admin_audit is append-only');
    END;

    CREATE TRIGGER IF NOT EXISTS admin_audit_no_delete
    BEFORE DELETE ON admin_audit
    BEGIN
      SELECT RAISE(ABORT, 'admin_audit is append-only');
    END;

    CREATE TABLE IF NOT EXISTS worker_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      author TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      central_time TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS worker_notes_employee ON worker_notes (employee_id);

    CREATE TRIGGER IF NOT EXISTS worker_notes_no_update
    BEFORE UPDATE ON worker_notes
    BEGIN
      SELECT RAISE(ABORT, 'worker_notes is append-only');
    END;

    CREATE TRIGGER IF NOT EXISTS worker_notes_no_delete
    BEFORE DELETE ON worker_notes
    BEGIN
      SELECT RAISE(ABORT, 'worker_notes is append-only');
    END;

    CREATE TABLE IF NOT EXISTS worker_documents (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      document_type TEXT NOT NULL CHECK (document_type IN ('drivers_license', 'other_id', 'certification', 'other')),
      stored_name TEXT NOT NULL UNIQUE,
      original_name TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      uploaded_by TEXT NOT NULL,
      uploaded_at TEXT NOT NULL,
      central_time TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS worker_documents_employee ON worker_documents (employee_id, uploaded_at);
  `);
  ensureColumn(db, "punches", "original_clock_in_at", "TEXT");
  ensureColumn(db, "punches", "original_clock_out_at", "TEXT");
  ensureColumn(db, "punches", "correction_reason", "TEXT");
  ensureColumn(db, "punches", "corrected_at", "TEXT");
  ensureColumn(db, "punches", "corrected_by", "TEXT");
  ensureColumn(db, "projects", "company_id", "TEXT REFERENCES companies(id)");
  ensureColumn(db, "projects", "owner_id", "TEXT REFERENCES employees(id)");
  ensureColumn(db, "employees", "note", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "company_id", "TEXT REFERENCES companies(id)");
  ensureColumn(db, "employees", "assigned_project_id", "TEXT REFERENCES projects(id)");
  ensureColumn(db, "employees", "assigned_foreman", "TEXT");
  ensureColumn(db, "employees", "in_house_foreman", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "portal_username", "TEXT");
  ensureColumn(db, "companies", "portal_pin_hash", "TEXT");
  ensureColumn(db, "companies", "portal_active", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "bill_rate", "REAL");
  ensureColumn(db, "projects", "bill_rate", "REAL");
  ensureColumn(db, "projects", "site_address", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "punches", "in_address", "TEXT NOT NULL DEFAULT ''");
  db.exec(`
    CREATE TABLE IF NOT EXISTS geo_address_cache (
      lat_key TEXT NOT NULL,
      lng_key TEXT NOT NULL,
      address TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (lat_key, lng_key)
    );
  `);
  ensureColumn(db, "timesheets", "approved_at", "TEXT");
  ensureColumn(db, "timesheets", "approved_company_id", "TEXT REFERENCES companies(id)");
  ensureColumn(db, "timesheets", "approved_company_name", "TEXT");
  ensureColumn(db, "timesheets", "approved_foreman_name", "TEXT");
  ensureColumn(db, "timesheets", "approved_admin_id", "TEXT REFERENCES employees(id)");
  ensureColumn(db, "timesheets", "approved_admin_name", "TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS projects_company ON projects (company_id);
    CREATE INDEX IF NOT EXISTS projects_owner ON projects (owner_id);
    CREATE INDEX IF NOT EXISTS employees_assigned_project ON employees (assigned_project_id);
    CREATE INDEX IF NOT EXISTS employees_company ON employees (company_id);
    CREATE UNIQUE INDEX IF NOT EXISTS companies_portal_username
      ON companies (portal_username)
      WHERE portal_username IS NOT NULL;

    CREATE TABLE IF NOT EXISTS company_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      company_id TEXT NOT NULL REFERENCES companies(id),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS timesheet_flags (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      week_ending TEXT NOT NULL,
      company_id TEXT NOT NULL REFERENCES companies(id),
      company_name TEXT NOT NULL,
      note TEXT NOT NULL,
      flagged_at TEXT NOT NULL,
      UNIQUE (employee_id, project_id, week_ending)
    );

    CREATE TABLE IF NOT EXISTS mailbox_items (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('flag', 'hours')),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled')),
      employee_id TEXT NOT NULL REFERENCES employees(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      week_ending TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL,
      handled_at TEXT,
      handled_by TEXT
    );

    CREATE INDEX IF NOT EXISTS mailbox_items_created ON mailbox_items (created_at);

    CREATE TABLE IF NOT EXISTS hour_resets (
      employee_id TEXT NOT NULL REFERENCES employees(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      week_ending TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (employee_id, project_id, week_ending)
    );

    CREATE TRIGGER IF NOT EXISTS timesheets_lock_approved
    BEFORE UPDATE ON timesheets
    WHEN OLD.approved_at IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'approved timesheet is locked');
    END;

    CREATE TRIGGER IF NOT EXISTS timesheets_lock_approved_delete
    BEFORE DELETE ON timesheets
    WHEN OLD.approved_at IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'approved timesheet is locked');
    END;
  `);
  ensureColumn(db, "timesheet_flags", "kind", "TEXT NOT NULL DEFAULT 'flag'");
  ensureColumn(db, "mailbox_items", "foreman_name", "TEXT");
  ensureColumn(db, "agent_tokens", "created_by", "TEXT REFERENCES employees(id)");
  ensureColumn(db, "agent_tokens", "revoked_by", "TEXT REFERENCES employees(id)");
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_foremen (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      name TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS company_foremen_company ON company_foremen (company_id);

    CREATE UNIQUE INDEX IF NOT EXISTS company_foremen_active_name
      ON company_foremen (company_id, name COLLATE NOCASE)
      WHERE active = 1;
  `);
  ensureColumn(db, "company_sessions", "foreman_id", "TEXT REFERENCES company_foremen(id)");
  db.exec(`
    CREATE TABLE IF NOT EXISTS webauthn_challenges (
      id TEXT PRIMARY KEY,
      employee_id TEXT REFERENCES employees(id),
      challenge TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK (kind IN ('registration', 'authentication')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS webauthn_challenges_expires ON webauthn_challenges (expires_at);

    CREATE TABLE IF NOT EXISTS passkeys (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      credential_id TEXT NOT NULL UNIQUE,
      public_key BLOB NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
      device_label TEXT NOT NULL,
      transports TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT
    );

    CREATE INDEX IF NOT EXISTS passkeys_employee ON passkeys (employee_id);

    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      position TEXT NOT NULL CHECK (position IN (
        'Commercial HVAC', 'Sheet Metal', 'Pipefitting', 'Plumbing', 'Electrical',
        'Welding', 'Concrete', 'Carpentry', 'Drywall', 'Masonry', 'Class A CDL Driver',
        'Heavy Equipment Operator', 'General Labor', 'Other'
      )),
      position_other TEXT NOT NULL DEFAULT '',
      years_experience INTEGER NOT NULL CHECK (years_experience >= 0 AND years_experience <= 60),
      own_tools TEXT NOT NULL CHECK (own_tools IN ('yes', 'partial', 'no')),
      drivers_license TEXT NOT NULL CHECK (drivers_license IN ('yes', 'no')),
      certifications TEXT NOT NULL DEFAULT '',
      willing_to_travel TEXT NOT NULL CHECK (willing_to_travel IN ('yes', 'no')),
      preferred_language TEXT NOT NULL CHECK (preferred_language IN ('english', 'spanish')),
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      availability_start TEXT NOT NULL,
      work_history_json TEXT NOT NULL,
      references_json TEXT NOT NULL,
      consent INTEGER NOT NULL CHECK (consent = 1)
    );

    CREATE INDEX IF NOT EXISTS applications_created ON applications (created_at DESC);
  `);
  ensureColumn(db, "applications", "address1", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "applications", "address2", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "applications", "postal_zip", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "applications", "emergency_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "applications", "emergency_relationship", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "applications", "emergency_phone", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "applications", "hired_at", "TEXT");
  ensureColumn(db, "applications", "hired_employee_id", "TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS applications_hired_employee ON applications (hired_employee_id)");
  db.exec(`
    CREATE TABLE IF NOT EXISTS new_hire_packets (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL UNIQUE REFERENCES applications(id),
      employee_id TEXT REFERENCES employees(id),
      created_at TEXT NOT NULL,
      signed_at TEXT NOT NULL,
      signature_name TEXT NOT NULL,
      first_name TEXT NOT NULL,
      middle_initial TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL,
      other_last_names TEXT NOT NULL DEFAULT '',
      address1 TEXT NOT NULL,
      address2 TEXT NOT NULL DEFAULT '',
      postal_city TEXT NOT NULL,
      postal_state TEXT NOT NULL,
      postal_zip TEXT NOT NULL,
      ssn_ciphertext TEXT,
      dob_ciphertext TEXT NOT NULL,
      filing_status TEXT NOT NULL DEFAULT '' CHECK (filing_status IN ('', 'single', 'married_joint', 'head')),
      w4_exempt INTEGER NOT NULL CHECK (w4_exempt IN (0, 1)),
      step2 TEXT NOT NULL CHECK (step2 IN ('none', 'estimator', 'worksheet', 'two_jobs')),
      step3_children INTEGER NOT NULL CHECK (step3_children >= 0 AND step3_children <= 15),
      step3_other_dependents INTEGER NOT NULL CHECK (step3_other_dependents >= 0 AND step3_other_dependents <= 15),
      step3_other_credits_cents INTEGER NOT NULL CHECK (step3_other_credits_cents >= 0),
      step3_total_cents INTEGER NOT NULL CHECK (step3_total_cents >= 0),
      step4a_cents INTEGER NOT NULL CHECK (step4a_cents >= 0),
      step4b_cents INTEGER NOT NULL CHECK (step4b_cents >= 0),
      step4c_cents INTEGER NOT NULL CHECK (step4c_cents >= 0),
      citizenship TEXT NOT NULL CHECK (citizenship IN (
        'citizen', 'noncitizen_national', 'permanent_resident', 'authorized_alien'
      )),
      work_auth_until TEXT NOT NULL DEFAULT '',
      i9_document TEXT NOT NULL CHECK (i9_document IN ('none', 'a_number', 'i94', 'passport')),
      a_number_ciphertext TEXT,
      i94_ciphertext TEXT,
      passport_ciphertext TEXT,
      passport_country TEXT NOT NULL DEFAULT '',
      preparer_used INTEGER NOT NULL CHECK (preparer_used IN (0, 1)),
      preparer_first_name TEXT NOT NULL DEFAULT '',
      preparer_last_name TEXT NOT NULL DEFAULT '',
      preparer_address1 TEXT NOT NULL DEFAULT '',
      preparer_address2 TEXT NOT NULL DEFAULT '',
      preparer_city TEXT NOT NULL DEFAULT '',
      preparer_state TEXT NOT NULL DEFAULT '',
      preparer_zip TEXT NOT NULL DEFAULT '',
      preparer_signature TEXT NOT NULL DEFAULT '',
      bank_name TEXT NOT NULL DEFAULT '',
      routing_ciphertext TEXT,
      account_ciphertext TEXT,
      account_type TEXT NOT NULL DEFAULT '' CHECK (account_type IN ('', 'checking', 'savings')),
      deposit_ack INTEGER NOT NULL DEFAULT 0 CHECK (deposit_ack IN (0, 1)),
      pay_method TEXT NOT NULL DEFAULT 'direct_deposit' CHECK (pay_method IN ('direct_deposit', 'check_mail', 'check_pickup')),
      packet_ack INTEGER NOT NULL CHECK (packet_ack = 1),
      ack_version TEXT NOT NULL,
      emergency_name TEXT NOT NULL,
      emergency_relationship TEXT NOT NULL,
      emergency_phone TEXT NOT NULL,
      w4_revision TEXT NOT NULL,
      i9_revision TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS new_hire_packets_employee
      ON new_hire_packets (employee_id)
      WHERE employee_id IS NOT NULL;
  `);
  relaxPacketPayMethod(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS new_hire_links (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id),
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      superseded_at TEXT,
      created_by TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS new_hire_links_application ON new_hire_links (application_id);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_invites (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      superseded_at TEXT,
      created_by TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS admin_invites_employee ON admin_invites (employee_id);
  `);
  ensureColumn(db, "employees", "hired_at", "TEXT");
  ensureColumn(db, "employees", "deactivated_at", "TEXT");
  ensureColumn(db, "employees", "personal_deleted_at", "TEXT");
  ensureColumn(db, "applications", "personal_deleted_at", "TEXT");
  db.exec(`
    UPDATE employees
    SET hired_at = created_at
    WHERE role = 'employee' AND hired_at IS NULL;

    UPDATE employees
    SET deactivated_at = (
      SELECT created_at FROM admin_audit
      WHERE target_id = employees.id
        AND action IN ('employee.deactivate', 'employee.delete')
      ORDER BY id DESC
      LIMIT 1
    )
    WHERE active = 0
      AND deactivated_at IS NULL
      AND EXISTS (
        SELECT 1 FROM admin_audit
        WHERE target_id = employees.id
          AND action IN ('employee.deactivate', 'employee.delete')
      );
  `);
  ensureColumn(db, "companies", "overtime_terms", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "companies", "email", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "companies", "site_lat", "REAL");
  ensureColumn(db, "companies", "site_lng", "REAL");
  ensureColumn(db, "companies", "geofence_radius_ft", "REAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_bill_rates (
      company_id TEXT NOT NULL REFERENCES companies(id),
      position INTEGER NOT NULL,
      trade TEXT NOT NULL,
      hourly_rate REAL NOT NULL,
      PRIMARY KEY (company_id, position)
    );

    CREATE TABLE IF NOT EXISTS company_proposals (
      company_id TEXT PRIMARY KEY REFERENCES companies(id),
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      body BLOB NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  migrateLegacyProposals(db);
  rebucketSaturdayWeeks(db);
  ensureColumn(db, "new_hire_packets", "signature_png_ciphertext", "TEXT");
  ensureColumn(db, "new_hire_packets", "ack_at_will", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "new_hire_packets", "ack_handbook", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "new_hire_packets", "ack_truthful", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "new_hire_packets", "tax_form", "TEXT NOT NULL DEFAULT 'w4'");
  ensureColumn(db, "new_hire_packets", "w9_business_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "new_hire_packets", "w9_tax_class", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "new_hire_packets", "w9_certified", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "employees", "pin_ciphertext", "TEXT");
  ensureColumn(db, "companies", "portal_pin_ciphertext", "TEXT");
  ensureColumn(db, "companies", "archived", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "company_foremen", "pin_ciphertext", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS pin_notices (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled')),
      subject_name TEXT NOT NULL,
      role_label TEXT NOT NULL,
      company_name TEXT NOT NULL,
      pin_ciphertext TEXT NOT NULL,
      created_at TEXT NOT NULL,
      handled_at TEXT,
      handled_by TEXT
    );

    CREATE INDEX IF NOT EXISTS pin_notices_created ON pin_notices (created_at);
  `);
  ensureColumn(db, "employees", "pending_approval", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "employees", "ssn_last4_ciphertext", "TEXT");
  ensureColumn(db, "employees", "first_name", "TEXT");
  ensureColumn(db, "employees", "last_name", "TEXT");
  ensureColumn(db, "employees", "draft_id", "TEXT");
  ensureColumn(db, "employees", "status_token_hash", "TEXT");
  ensureColumn(db, "applications", "source", "TEXT NOT NULL DEFAULT 'applicant'");
  ensureColumn(db, "applications", "pending_employee_id", "TEXT");
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS employees_draft_id
      ON employees (draft_id)
      WHERE draft_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS signup_notices (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'handled')),
      employee_id TEXT NOT NULL,
      application_id TEXT NOT NULL,
      subject_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL,
      created_at TEXT NOT NULL,
      handled_at TEXT,
      handled_by TEXT
    );

    CREATE INDEX IF NOT EXISTS signup_notices_created ON signup_notices (created_at);

    CREATE TABLE IF NOT EXISTS contractor_w9 (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL UNIQUE REFERENCES employees(id),
      application_id TEXT NOT NULL REFERENCES applications(id),
      legal_name TEXT NOT NULL,
      business_name TEXT NOT NULL DEFAULT '',
      tax_class TEXT NOT NULL CHECK (tax_class IN ('individual', 'llc', 'c_corp', 's_corp', 'partnership')),
      address1 TEXT NOT NULL,
      address2 TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      postal_zip TEXT NOT NULL,
      tin_ciphertext TEXT,
      signature_png_ciphertext TEXT NOT NULL,
      certified INTEGER NOT NULL DEFAULT 0 CHECK (certified IN (0, 1)),
      signed_at TEXT NOT NULL,
      signed_date TEXT NOT NULL
    );
  `);
  ensureColumn(db, "signup_notices", "stage", "TEXT NOT NULL DEFAULT 'packet'");
  ensureColumn(db, "employees", "phone", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "email", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "address1", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "address2", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "city", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "state", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "postal_zip", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "trade", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "emergency_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "emergency_relationship", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "emergency_phone", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "tin_ciphertext", "TEXT");
  ensureColumn(db, "employees", "w9_business_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "employees", "w9_tax_class", "TEXT NOT NULL DEFAULT ''");
  relaxNotNull(db, "new_hire_packets", "ssn_ciphertext");
  relaxNotNull(db, "contractor_w9", "tin_ciphertext");
  relaxW9Certified(db);
  relaxApplicationPosition(db);
  ensureColumn(db, "new_hire_packets", "reviewed_at", "TEXT");
  ensureColumn(db, "new_hire_packets", "reviewed_by", "TEXT NOT NULL DEFAULT ''");
  allowSuperAdminRole(db);
  upgradeNamedSuperAdmin(db);
  ensureColumn(db, "projects", "time_zone", "TEXT NOT NULL DEFAULT 'America/Chicago'");
  backfillSiteTimeZones(db);
}

function allowSuperAdminRole(db) {
  const master = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'employees'").get();
  const original = String(master?.sql || "");
  if (!original || original.includes("'superadmin'")) return;
  if (!original.includes("CHECK (role IN ('employee', 'admin'))")) return;
  const columns = db.prepare("PRAGMA table_info(employees)").all();
  const nextSql = original
    .replace(/CREATE TABLE(?: IF NOT EXISTS)? "?employees"?/, "CREATE TABLE employees_next")
    .replace("CHECK (role IN ('employee', 'admin'))", "CHECK (role IN ('employee', 'admin', 'superadmin'))");
  if (!nextSql.includes("employees_next") || !nextSql.includes("'superadmin'")) {
    throw new Error("Could not allow the super admin role.");
  }
  const names = columns.map((item) => item.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(nextSql);
      db.exec(`INSERT INTO employees_next (${names}) SELECT ${names} FROM employees`);
      db.exec("DROP TABLE employees");
      db.exec("ALTER TABLE employees_next RENAME TO employees");
      db.exec("CREATE INDEX IF NOT EXISTS employees_assigned_project ON employees (assigned_project_id)");
      db.exec("CREATE INDEX IF NOT EXISTS employees_company ON employees (company_id)");
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS employees_draft_id
          ON employees (draft_id)
          WHERE draft_id IS NOT NULL
      `);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function upgradeNamedSuperAdmin(db) {
  db.prepare(
    "UPDATE employees SET role = 'superadmin' WHERE username = ? COLLATE NOCASE AND role = 'admin'",
  ).run(SUPER_ADMIN_USERNAME);
}

function relaxApplicationPosition(db) {
  const master = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'").get();
  const original = String(master?.sql || "");
  if (!original || original.includes("position = '' OR position IN")) return;
  if (!original.includes("CHECK (position IN")) return;
  const columns = db.prepare("PRAGMA table_info(applications)").all();
  const nextSql = original
    .replace(/CREATE TABLE(?: IF NOT EXISTS)? "?applications"?/, "CREATE TABLE applications_next")
    .replace(
      /position TEXT NOT NULL CHECK \(position IN \(/,
      "position TEXT NOT NULL DEFAULT '' CHECK (position = '' OR position IN (",
    );
  if (!nextSql.includes("applications_next") || !nextSql.includes("position = '' OR position IN")) {
    throw new Error("Could not allow a blank trade on applications.");
  }
  const names = columns.map((item) => item.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(nextSql);
      db.exec(`INSERT INTO applications_next (${names}) SELECT ${names} FROM applications`);
      db.exec("DROP TABLE applications");
      db.exec("ALTER TABLE applications_next RENAME TO applications");
      db.exec("CREATE INDEX IF NOT EXISTS applications_created ON applications (created_at DESC)");
      db.exec("CREATE INDEX IF NOT EXISTS applications_hired_employee ON applications (hired_employee_id)");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function relaxW9Certified(db) {
  const master = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'contractor_w9'").get();
  const original = String(master?.sql || "");
  if (!original.includes("CHECK (certified = 1)")) return;
  const columns = db.prepare("PRAGMA table_info(contractor_w9)").all();
  const nextSql = original
    .replace(/CREATE TABLE(?: IF NOT EXISTS)? "?contractor_w9"?/, "CREATE TABLE contractor_w9_next")
    .replace("CHECK (certified = 1)", "CHECK (certified IN (0, 1))");
  if (!nextSql.includes("contractor_w9_next") || nextSql.includes("CHECK (certified = 1)")) {
    throw new Error("Could not store an unchecked W-9 certification.");
  }
  const names = columns.map((item) => item.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(nextSql);
      db.exec(`INSERT INTO contractor_w9_next (${names}) SELECT ${names} FROM contractor_w9`);
      db.exec("DROP TABLE contractor_w9");
      db.exec("ALTER TABLE contractor_w9_next RENAME TO contractor_w9");
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function relaxNotNull(db, table, column) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  const target = columns.find((item) => item.name === column);
  if (!target || target.notnull === 0) return;
  const master = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const original = String(master?.sql || "");
  const nextSql = original
    .replace(new RegExp(`CREATE TABLE(?: IF NOT EXISTS)? "?${table}"?`), `CREATE TABLE ${table}_next`)
    .replace(new RegExp(`${column}\\s+TEXT\\s+NOT NULL`), `${column} TEXT`);
  if (!nextSql.includes(`${table}_next`) || new RegExp(`${column}\\s+TEXT\\s+NOT NULL`).test(nextSql)) {
    throw new Error(`Could not make ${table}.${column} optional.`);
  }
  const names = columns.map((item) => item.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(nextSql);
      db.exec(`INSERT INTO ${table}_next (${names}) SELECT ${names} FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${table}_next RENAME TO ${table}`);
      if (table === "new_hire_packets") {
        db.exec(`
          CREATE UNIQUE INDEX IF NOT EXISTS new_hire_packets_employee
            ON new_hire_packets (employee_id)
            WHERE employee_id IS NOT NULL
        `);
      }
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function relaxPacketPayMethod(db) {
  const columns = db.prepare("PRAGMA table_info(new_hire_packets)").all();
  if (!columns.length) return;
  const routing = columns.find((column) => column.name === "routing_ciphertext");
  if (!routing || routing.notnull === 0) {
    ensureColumn(
      db,
      "new_hire_packets",
      "pay_method",
      "TEXT NOT NULL DEFAULT 'direct_deposit' CHECK (pay_method IN ('direct_deposit', 'check_mail', 'check_pickup'))",
    );
    return;
  }
  const master = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'new_hire_packets'").get();
  const original = String(master?.sql || "");
  let nextSql = original
    .replace(/CREATE TABLE(?: IF NOT EXISTS)? new_hire_packets\b/, "CREATE TABLE new_hire_packets_next")
    .replace("bank_name TEXT NOT NULL,", "bank_name TEXT NOT NULL DEFAULT '',")
    .replace("routing_ciphertext TEXT NOT NULL", "routing_ciphertext TEXT")
    .replace("account_ciphertext TEXT NOT NULL", "account_ciphertext TEXT")
    .replace(
      "account_type TEXT NOT NULL CHECK (account_type IN ('checking', 'savings')),",
      "account_type TEXT NOT NULL DEFAULT '' CHECK (account_type IN ('', 'checking', 'savings')),",
    )
    .replace(
      "deposit_ack INTEGER NOT NULL CHECK (deposit_ack = 1),",
      "deposit_ack INTEGER NOT NULL DEFAULT 0 CHECK (deposit_ack IN (0, 1)),\n      pay_method TEXT NOT NULL DEFAULT 'direct_deposit' CHECK (pay_method IN ('direct_deposit', 'check_mail', 'check_pickup')),",
    );
  const extras = columns.filter((column) => !new RegExp(`\\b${column.name}\\b`).test(original));
  if (extras.length) {
    const trimmed = nextSql.trimEnd().replace(/;+\s*$/, "");
    if (!trimmed.endsWith(")")) throw new Error("Could not update the new-hire packet pay method columns.");
    const added = extras.map((column) => {
      let definition = `${column.name} ${column.type || "TEXT"}`;
      if (column.notnull) definition += " NOT NULL";
      if (column.dflt_value != null) definition += ` DEFAULT ${column.dflt_value}`;
      if (column.pk) definition += " PRIMARY KEY";
      return definition;
    }).join(",\n      ");
    nextSql = `${trimmed.slice(0, -1)},\n      ${added}\n    )`;
  }
  if (!nextSql.includes("pay_method TEXT NOT NULL") || !nextSql.includes("new_hire_packets_next")) {
    throw new Error("Could not update the new-hire packet pay method columns.");
  }
  const names = columns.map((column) => column.name).join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(nextSql);
      db.exec(`INSERT INTO new_hire_packets_next (${names}) SELECT ${names} FROM new_hire_packets`);
      db.exec("DROP TABLE new_hire_packets");
      db.exec("ALTER TABLE new_hire_packets_next RENAME TO new_hire_packets");
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS new_hire_packets_employee
          ON new_hire_packets (employee_id)
          WHERE employee_id IS NOT NULL
      `);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

function legacyProposalId(companyId) {
  return crypto.createHash("sha256").update(`company_proposals:${companyId}`).digest("hex").slice(0, 32);
}

function legacyCentralTime(createdAt) {
  const parsed = new Date(createdAt);
  if (Number.isNaN(parsed.getTime())) return String(createdAt || "");
  return centralStamp(parsed);
}

function migrateLegacyProposals(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_proposal_files (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      body BLOB NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      central_time TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS company_proposal_files_company
      ON company_proposal_files (company_id, created_at);

    CREATE TABLE IF NOT EXISTS company_proposal_imports (
      company_id TEXT PRIMARY KEY
    );
  `);
  const legacy = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'company_proposals'").get();
  if (!legacy) return;
  const rows = db
    .prepare(
      `SELECT company_id, filename, content_type, size_bytes, body, created_at
       FROM company_proposals
       WHERE company_id NOT IN (SELECT company_id FROM company_proposal_imports)`,
    )
    .all();
  if (!rows.length) return;
  const actorFor = db.prepare(
    `SELECT actor FROM admin_audit
     WHERE target_id = ? AND action = 'company.create'
     ORDER BY id ASC
     LIMIT 1`,
  );
  const companyExists = db.prepare("SELECT 1 AS ok FROM companies WHERE id = ?");
  const existing = db.prepare("SELECT id FROM company_proposal_files WHERE id = ?");
  const insert = db.prepare(
    `INSERT INTO company_proposal_files (
       id, company_id, filename, content_type, size_bytes, body, uploaded_by, created_at, central_time
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const mark = db.prepare("INSERT INTO company_proposal_imports (company_id) VALUES (?)");
  db.transaction(() => {
    for (const row of rows) {
      if (!companyExists.get(row.company_id)) {
        mark.run(row.company_id);
        continue;
      }
      const id = legacyProposalId(row.company_id);
      if (!existing.get(id)) {
        const body = Buffer.isBuffer(row.body) ? row.body : Buffer.from(row.body);
        const actor = actorFor.get(row.company_id)?.actor || "cli";
        insert.run(
          id,
          row.company_id,
          row.filename,
          row.content_type,
          body.length,
          body,
          actor,
          row.created_at,
          legacyCentralTime(row.created_at),
        );
      }
      mark.run(row.company_id);
    }
  })();
}

function ensureColumn(db, table, name, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}
