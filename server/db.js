import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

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
      role TEXT NOT NULL CHECK (role IN ('employee', 'admin')),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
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
      corrected_at TEXT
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
  `);
  ensureColumn(db, "punches", "original_clock_in_at", "TEXT");
  ensureColumn(db, "punches", "original_clock_out_at", "TEXT");
  ensureColumn(db, "punches", "correction_reason", "TEXT");
  ensureColumn(db, "punches", "corrected_at", "TEXT");
  ensureColumn(db, "projects", "company_id", "TEXT REFERENCES companies(id)");
  ensureColumn(db, "projects", "owner_id", "TEXT REFERENCES employees(id)");
  ensureColumn(db, "employees", "assigned_project_id", "TEXT REFERENCES projects(id)");
  ensureColumn(db, "employees", "assigned_foreman", "TEXT");
  ensureColumn(db, "employees", "in_house_foreman", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "portal_username", "TEXT");
  ensureColumn(db, "companies", "portal_pin_hash", "TEXT");
  ensureColumn(db, "companies", "portal_active", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "companies", "bill_rate", "REAL");
  ensureColumn(db, "projects", "bill_rate", "REAL");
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
}

function ensureColumn(db, table, name, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}
