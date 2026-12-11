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
      revoked_at TEXT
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
  ensureColumn(db, "companies", "bill_rate", "REAL");
  ensureColumn(db, "projects", "bill_rate", "REAL");
  db.exec(`
    CREATE INDEX IF NOT EXISTS projects_company ON projects (company_id);
    CREATE INDEX IF NOT EXISTS projects_owner ON projects (owner_id);
  `);
  // Client company logins are not employees. Their sessions are a separate
  // table so a client token cannot satisfy a crew or admin session lookup.
  db.exec(`
    CREATE TABLE IF NOT EXISTS client_accounts (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS client_accounts_company ON client_accounts (company_id);

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id),
      invoice_number TEXT NOT NULL UNIQUE,
      week_ending TEXT NOT NULL,
      week_start TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft', 'ready', 'sent', 'payment_submitted', 'paid')),
      total REAL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      ready_at TEXT,
      sent_at TEXT,
      paid_at TEXT,
      UNIQUE (company_id, week_ending)
    );

    CREATE INDEX IF NOT EXISTS invoices_company ON invoices (company_id, week_ending);

    CREATE TABLE IF NOT EXISTS invoice_lines (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES invoices(id),
      employee_id TEXT NOT NULL REFERENCES employees(id),
      project_id TEXT NOT NULL REFERENCES projects(id),
      employee_name TEXT NOT NULL,
      project_name TEXT NOT NULL,
      regular_hours REAL NOT NULL,
      overtime_hours REAL NOT NULL,
      bill_rate REAL,
      line_total REAL,
      UNIQUE (invoice_id, employee_id, project_id)
    );

    CREATE INDEX IF NOT EXISTS invoice_lines_invoice ON invoice_lines (invoice_id);

    CREATE TABLE IF NOT EXISTS invoice_payments (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL UNIQUE REFERENCES invoices(id),
      method TEXT NOT NULL CHECK (method IN ('ach', 'check', 'other')),
      amount REAL NOT NULL,
      reference TEXT NOT NULL,
      paid_on TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      confirmed_at TEXT,
      confirmed_by TEXT
    );

    CREATE TABLE IF NOT EXISTS client_sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      client_account_id TEXT NOT NULL REFERENCES client_accounts(id),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );
  `);
}

function ensureColumn(db, table, name, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((column) => column.name === name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}
