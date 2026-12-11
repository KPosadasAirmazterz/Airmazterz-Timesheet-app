import crypto from "node:crypto";
import { recordAdminAudit } from "./audit.js";
import { round2, summarizePunches } from "./hours.js";
import { PAYMENT_TERMS } from "../public/shared/payment-terms.js";
import { addDays, chicagoDate, isSunday, isValidISODate, weekEndingForInstant, weekStartMonday } from "./time.js";

export { PAYMENT_TERMS };

export const OVERTIME_MULTIPLIER = 1.5;

const STATUS_LABEL = {
  draft: "Draft",
  ready: "Ready",
  sent: "Sent",
  payment_submitted: "Payment submitted",
  paid: "Paid",
};

const CLIENT_VISIBLE = new Set(["sent", "payment_submitted", "paid"]);

const METHOD_LABEL = {
  ach: "ACH",
  check: "Check",
  other: "Other",
};

function fail(status, message, issues) {
  const error = new Error(message);
  error.status = status;
  if (issues) error.issues = issues;
  throw error;
}

function pick(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Invalid request.");
  const extra = Object.keys(body).filter((key) => !allowed.includes(key));
  if (extra.length) fail(400, `Unknown field: ${extra[0]}`);
  return body;
}

function moneyEqual(left, right) {
  if (left == null || right == null) return left == null && right == null;
  return round2(left) === round2(right);
}

function toCents(dollars) {
  return Math.round((round2(dollars) + Number.EPSILON) * 100);
}

/**
 * Regular hours at the bill rate, overtime hours at 1.5× that rate.
 * The overtime rate is rounded to the cent, then each amount is rounded to the cent.
 */
export function priceLine(regularHours, overtimeHours, billRate) {
  const rate = round2(billRate);
  const regular = round2(regularHours);
  const overtime = round2(overtimeHours);
  const overtimeRate = round2(rate * OVERTIME_MULTIPLIER);
  const regularAmount = round2(regular * rate);
  const overtimeAmount = round2(overtime * overtimeRate);
  return {
    rate,
    overtimeRate,
    regularAmount,
    overtimeAmount,
    lineTotal: round2(regularAmount + overtimeAmount),
  };
}

/** Independent cent path for the second total check. Same rounding rule as priceLine. */
export function priceLineAgain(regularHours, overtimeHours, billRate) {
  const rateCents = toCents(billRate);
  const overtimeRateCents = Math.round(rateCents * OVERTIME_MULTIPLIER);
  const regularCents = Math.round(round2(regularHours) * rateCents);
  const overtimeCents = Math.round(round2(overtimeHours) * overtimeRateCents);
  const totalCents = regularCents + overtimeCents;
  return {
    rate: rateCents / 100,
    overtimeRate: overtimeRateCents / 100,
    regularAmount: regularCents / 100,
    overtimeAmount: overtimeCents / 100,
    lineTotal: totalCents / 100,
  };
}

export function sumMoney(amounts) {
  return round2(amounts.reduce((sum, value) => sum + Number(value), 0));
}

export function sumMoneyAgain(amounts) {
  const cents = amounts.reduce((sum, value) => sum + toCents(value), 0);
  return cents / 100;
}

function invoiceTotal(lines) {
  if (lines.some((line) => line.lineTotal == null)) return null;
  return sumMoney(lines.map((line) => line.lineTotal));
}

function punchesInWeek(db, weekEnding) {
  const weekStart = weekStartMonday(weekEnding);
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  return db
    .prepare(
      `SELECT p.id, p.employee_id, p.project_id, p.clock_in_at, p.clock_out_at, p.hours,
              e.display_name AS employee_name
       FROM punches p
       JOIN employees e ON e.id = p.employee_id
       WHERE p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?`,
    )
    .all(rangeStart, rangeEnd)
    .filter((row) => {
      const date = chicagoDate(row.clock_in_at);
      return date >= weekStart && date <= weekEnding;
    });
}

function linesForCompany(company, projects, punches, weekEnding) {
  const projectIds = new Set(projects.map((project) => project.id));
  const byEmployee = new Map();
  for (const punch of punches) {
    if (!byEmployee.has(punch.employee_id)) byEmployee.set(punch.employee_id, []);
    byEmployee.get(punch.employee_id).push(punch);
  }
  const lines = [];
  for (const [employeeId, employeePunches] of byEmployee) {
    if (!employeePunches.some((punch) => projectIds.has(punch.project_id))) continue;
    const employeeName = employeePunches[0].employee_name || "Worker";
    for (const project of projects) {
      const summary = summarizePunches(employeePunches, weekEnding, project.id);
      if (summary.total <= 0) continue;
      const rate = project.bill_rate == null ? company.bill_rate : project.bill_rate;
      const priced = rate == null ? null : priceLine(summary.regular, summary.overtime, rate);
      lines.push({
        employeeId,
        projectId: project.id,
        employeeName,
        projectName: project.name,
        regularHours: summary.regular,
        overtimeHours: summary.overtime,
        billRate: priced ? priced.rate : null,
        lineTotal: priced ? priced.lineTotal : null,
      });
    }
  }
  lines.sort(
    (a, b) =>
      a.projectName.localeCompare(b.projectName, "en", { sensitivity: "base" }) ||
      a.employeeName.localeCompare(b.employeeName, "en", { sensitivity: "base" }) ||
      a.employeeId.localeCompare(b.employeeId),
  );
  return lines;
}

function draftLines(db, companyId, weekEnding) {
  const company = db.prepare("SELECT id, name, bill_rate FROM companies WHERE id = ?").get(companyId);
  if (!company) return [];
  const projects = db
    .prepare("SELECT id, name, bill_rate FROM projects WHERE company_id = ? ORDER BY name COLLATE NOCASE")
    .all(companyId);
  return linesForCompany(company, projects, punchesInWeek(db, weekEnding), weekEnding);
}

function lineSignature(lines) {
  return JSON.stringify(
    lines.map((line) => [
      line.employeeId,
      line.projectId,
      line.regularHours,
      line.overtimeHours,
      line.billRate,
      line.lineTotal,
      line.employeeName,
      line.projectName,
    ]),
  );
}

function storedSignature(rows) {
  return JSON.stringify(
    rows.map((row) => [
      row.employee_id,
      row.project_id,
      row.regular_hours,
      row.overtime_hours,
      row.bill_rate,
      row.line_total,
      row.employee_name,
      row.project_name,
    ]),
  );
}

function writeLines(db, invoiceId, lines) {
  db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").run(invoiceId);
  const insert = db.prepare(
    `INSERT INTO invoice_lines (
       id, invoice_id, employee_id, project_id, employee_name, project_name,
       regular_hours, overtime_hours, bill_rate, line_total
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const line of lines) {
    insert.run(
      crypto.randomUUID(),
      invoiceId,
      line.employeeId,
      line.projectId,
      line.employeeName,
      line.projectName,
      line.regularHours,
      line.overtimeHours,
      line.billRate,
      line.lineTotal,
    );
  }
}

function invoiceNumber(weekEnding) {
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `INV-${weekEnding.replace(/-/g, "")}-${suffix}`;
}

function summaryOf(companyName, weekEnding, total, lineCount, status) {
  return {
    name: companyName,
    weekEnding,
    status: STATUS_LABEL[status] || status,
    total,
    lines: lineCount,
  };
}

function requireWeekEnding(value) {
  const weekEnding = value || weekEndingForInstant(new Date());
  if (typeof weekEnding !== "string" || !isSunday(weekEnding)) {
    fail(400, "Week ending must be the Sunday that ends the week.");
  }
  return weekEnding;
}

export function generateDraftInvoices(db, input, actor) {
  const body = pick(input || {}, ["weekEnding"]);
  const weekEnding = requireWeekEnding(body.weekEnding);
  const weekStart = weekStartMonday(weekEnding);
  const punches = punchesInWeek(db, weekEnding);
  const companies = db.prepare("SELECT id, name, bill_rate FROM companies ORDER BY name COLLATE NOCASE").all();
  const result = { weekEnding, weekStart, created: [], updated: [], unchanged: [], skipped: [] };
  const now = new Date().toISOString();

  for (const company of companies) {
    const projects = db
      .prepare("SELECT id, name, bill_rate FROM projects WHERE company_id = ?")
      .all(company.id);
    const lines = linesForCompany(company, projects, punches, weekEnding);
    if (lines.length === 0) continue;
    const existing = db
      .prepare("SELECT * FROM invoices WHERE company_id = ? AND week_ending = ?")
      .get(company.id, weekEnding);
    if (existing && existing.status !== "draft") {
      result.skipped.push({
        id: existing.id,
        companyId: company.id,
        companyName: company.name,
        status: existing.status,
        statusLabel: STATUS_LABEL[existing.status],
      });
      continue;
    }
    const total = invoiceTotal(lines);
    const stored = existing
      ? db.prepare("SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY project_name, employee_name").all(existing.id)
      : [];
    if (existing && storedSignature(stored) === lineSignature(lines) && moneyEqual(existing.total, total)) {
      result.unchanged.push({ id: existing.id, companyId: company.id, companyName: company.name });
      continue;
    }
    const id = existing ? existing.id : crypto.randomUUID();
    const number = existing ? existing.invoice_number : invoiceNumber(weekEnding);
    db.transaction(() => {
      if (!existing) {
        db.prepare(
          `INSERT INTO invoices (
             id, company_id, invoice_number, week_ending, week_start, status, total, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`,
        ).run(id, company.id, number, weekEnding, weekStart, total, now, now);
      } else {
        db.prepare("UPDATE invoices SET total = ?, updated_at = ? WHERE id = ?").run(total, now, id);
      }
      writeLines(db, id, lines);
      recordAdminAudit(db, {
        actor: actor || "cli",
        action: "invoice.generate",
        targetType: "invoice",
        targetId: id,
        before: existing ? summaryOf(company.name, weekEnding, existing.total, stored.length, "draft") : null,
        after: summaryOf(company.name, weekEnding, total, lines.length, "draft"),
      });
    })();
    const brief = { id, companyId: company.id, companyName: company.name, number, total };
    if (existing) result.updated.push(brief);
    else result.created.push(brief);
  }
  return result;
}

function loadInvoice(db, id) {
  if (typeof id !== "string" || !id) return null;
  return db.prepare("SELECT * FROM invoices WHERE id = ?").get(id) || null;
}

function loadLines(db, invoiceId) {
  return db
    .prepare(
      `SELECT * FROM invoice_lines
       WHERE invoice_id = ?
       ORDER BY project_name COLLATE NOCASE, employee_name COLLATE NOCASE`,
    )
    .all(invoiceId);
}

function loadPayment(db, invoiceId) {
  return db.prepare("SELECT * FROM invoice_payments WHERE invoice_id = ?").get(invoiceId) || null;
}

function presentLine(row, ids) {
  const line = {
    worker: row.employee_name,
    project: row.project_name,
    regularHours: row.regular_hours,
    overtimeHours: row.overtime_hours,
    rate: row.bill_rate == null ? null : row.bill_rate,
    lineTotal: row.line_total == null ? null : row.line_total,
  };
  if (ids) {
    line.employeeId = row.employee_id;
    line.projectId = row.project_id;
  }
  return line;
}

function presentPayment(payment) {
  if (!payment) return null;
  return {
    method: payment.method,
    methodLabel: METHOD_LABEL[payment.method] || payment.method,
    amount: payment.amount,
    reference: payment.reference,
    date: payment.paid_on,
    submittedAt: payment.submitted_at,
  };
}

function presentInvoice(db, invoice, { ids, companyId }) {
  const company = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(invoice.company_id);
  const lines = loadLines(db, invoice.id);
  const payment = loadPayment(db, invoice.id);
  return {
    id: invoice.id,
    number: invoice.invoice_number,
    weekEnding: invoice.week_ending,
    weekStart: invoice.week_start,
    status: invoice.status,
    statusLabel: STATUS_LABEL[invoice.status] || invoice.status,
    total: invoice.total == null ? null : invoice.total,
    needsBillRate: lines.some((line) => line.bill_rate == null),
    paymentTerms: PAYMENT_TERMS,
    company: companyId ? { id: company?.id || invoice.company_id, name: company?.name || "" } : { name: company?.name || "" },
    lines: lines.map((line) => presentLine(line, ids)),
    payment: presentPayment(payment),
  };
}

export function adminInvoice(db, id) {
  const invoice = loadInvoice(db, id);
  if (!invoice) fail(404, "Invoice not found.");
  return presentInvoice(db, invoice, { ids: true, companyId: true });
}

export function invoicesGroupedByCompany(db) {
  const invoices = db.prepare("SELECT * FROM invoices ORDER BY week_ending DESC, invoice_number").all();
  const grouped = new Map();
  for (const invoice of invoices) {
    const view = presentInvoice(db, invoice, { ids: true, companyId: true });
    if (!grouped.has(invoice.company_id)) grouped.set(invoice.company_id, []);
    grouped.get(invoice.company_id).push(view);
  }
  return grouped;
}

export function billRateFlags(db) {
  const rows = db
    .prepare(
      `SELECT pr.id AS project_id, pr.company_id, pr.bill_rate AS project_rate, c.bill_rate AS company_rate
       FROM projects pr
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE EXISTS (
         SELECT 1 FROM punches p
         WHERE p.project_id = pr.id AND p.clock_out_at IS NOT NULL AND COALESCE(p.hours, 0) > 0
       )`,
    )
    .all();
  const projects = new Set();
  const companies = new Set();
  for (const row of rows) {
    const rate = row.project_rate == null ? row.company_rate : row.project_rate;
    if (rate == null) {
      projects.add(row.project_id);
      if (row.company_id) companies.add(row.company_id);
    }
  }
  return { projects, companies };
}

function signedTimesheet(row) {
  if (!row) return false;
  return Boolean(String(row.signature || "").trim() && String(row.signature_date || "").trim() && String(row.date_submitted || "").trim());
}

function unique(issues) {
  const seen = new Set();
  const list = [];
  for (const issue of issues) {
    if (seen.has(issue)) continue;
    seen.add(issue);
    list.push(issue);
  }
  return list;
}

function hourKey(employeeId, projectId) {
  return `${employeeId}|${projectId}`;
}

function moneyIssues(storedLines, total) {
  const issues = [];
  const missing = storedLines.some((line) => line.bill_rate == null);
  if (missing) {
    if (total != null) issues.push("Invoice total does not match the lines.");
    return issues;
  }
  const first = [];
  const second = [];
  for (const line of storedLines) {
    const priced = priceLine(line.regular_hours, line.overtime_hours, line.bill_rate);
    const again = priceLineAgain(line.regular_hours, line.overtime_hours, line.bill_rate);
    first.push(priced.lineTotal);
    second.push(again.lineTotal);
    if (priced.lineTotal !== again.lineTotal) {
      issues.push(
        `Line total for ${line.employee_name} on ${line.project_name} did not match when it was recomputed a second time.`,
      );
    }
    if (!moneyEqual(line.line_total, priced.lineTotal) || !moneyEqual(line.line_total, again.lineTotal)) {
      issues.push(`Line total for ${line.employee_name} on ${line.project_name} does not match the bill rate.`);
    }
  }
  const totalFirst = sumMoney(first);
  const totalSecond = sumMoneyAgain(second);
  if (totalFirst !== totalSecond) {
    issues.push("Invoice total did not match when it was recomputed a second time.");
  }
  if (!moneyEqual(total, totalFirst) || !moneyEqual(total, totalSecond)) {
    issues.push("Invoice total does not match the lines.");
  }
  return issues;
}

export function invoiceIssues(db, invoice) {
  const issues = [];
  const storedLines = loadLines(db, invoice.id);
  const fresh = draftLines(db, invoice.company_id, invoice.week_ending);
  const storedByKey = new Map(storedLines.map((line) => [hourKey(line.employee_id, line.project_id), line]));
  const freshByKey = new Map(fresh.map((line) => [hourKey(line.employeeId, line.projectId), line]));

  for (const line of fresh) {
    const stored = storedByKey.get(hourKey(line.employeeId, line.projectId));
    if (!stored) {
      issues.push(`${line.employeeName} on ${line.projectName} has hours on the punches that are not on the invoice.`);
    } else if (!moneyEqual(stored.regular_hours, line.regularHours) || !moneyEqual(stored.overtime_hours, line.overtimeHours)) {
      issues.push(
        `${line.employeeName} on ${line.projectName}: invoice has ${stored.regular_hours} regular and ${stored.overtime_hours} overtime, punches have ${line.regularHours} regular and ${line.overtimeHours} overtime.`,
      );
    }
  }
  for (const stored of storedLines) {
    if (!freshByKey.has(hourKey(stored.employee_id, stored.project_id))) {
      issues.push(`${stored.employee_name} on ${stored.project_name} is on the invoice but the punches have no hours there.`);
    }
  }

  const timesheets = db
    .prepare(
      `SELECT t.employee_id, t.project_id, t.signature, t.signature_date, t.date_submitted,
              e.display_name AS employee_name, p.name AS project_name
       FROM timesheets t
       JOIN projects p ON p.id = t.project_id
       JOIN employees e ON e.id = t.employee_id
       WHERE p.company_id = ? AND t.week_ending = ?`,
    )
    .all(invoice.company_id, invoice.week_ending);
  const sheetByKey = new Map(timesheets.map((row) => [hourKey(row.employee_id, row.project_id), row]));
  for (const row of timesheets) {
    if (!signedTimesheet(row)) {
      issues.push(`${row.employee_name} on ${row.project_name} has no signed timesheet.`);
    }
  }
  for (const line of fresh) {
    const row = sheetByKey.get(hourKey(line.employeeId, line.projectId));
    if (!signedTimesheet(row)) {
      issues.push(`${line.employeeName} on ${line.projectName} has no signed timesheet.`);
    }
  }

  for (const line of fresh) {
    const stored = storedByKey.get(hourKey(line.employeeId, line.projectId));
    const storedRate = stored ? stored.bill_rate : null;
    if (storedRate == null && line.billRate == null) {
      issues.push(`Set a bill rate for ${line.projectName}.`);
    } else if (!moneyEqual(storedRate, line.billRate)) {
      if (storedRate == null) {
        issues.push(`Set a bill rate for ${line.projectName}. Generate this draft again so the rate is on the invoice.`);
      } else {
        issues.push(`Bill rate for ${line.projectName} changed. Generate this draft again before marking it ready.`);
      }
    }
  }
  for (const stored of storedLines) {
    if (stored.bill_rate == null && !freshByKey.has(hourKey(stored.employee_id, stored.project_id))) {
      issues.push(`Set a bill rate for ${stored.project_name}.`);
    }
  }

  issues.push(...moneyIssues(storedLines, invoice.total));
  return unique(issues);
}

function auditInvoice(invoice, companyName, extra = {}) {
  return {
    name: companyName,
    number: invoice.invoice_number,
    weekEnding: invoice.week_ending,
    status: STATUS_LABEL[invoice.status] || invoice.status,
    total: invoice.total,
    ...extra,
  };
}

export function markInvoiceReady(db, id, actor) {
  const invoice = loadInvoice(db, id);
  if (!invoice) fail(404, "Invoice not found.");
  if (invoice.status !== "draft") fail(400, "Only a draft invoice can be marked ready.");
  const issues = invoiceIssues(db, invoice);
  if (issues.length) fail(409, "This invoice cannot be marked ready.", issues);
  const company = db.prepare("SELECT name FROM companies WHERE id = ?").get(invoice.company_id);
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare("UPDATE invoices SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?").run(now, now, invoice.id);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "invoice.ready",
      targetType: "invoice",
      targetId: invoice.id,
      before: auditInvoice(invoice, company?.name || ""),
      after: auditInvoice({ ...invoice, status: "ready" }, company?.name || ""),
    });
  })();
  return adminInvoice(db, invoice.id);
}

export function sendInvoice(db, id, actor) {
  const invoice = loadInvoice(db, id);
  if (!invoice) fail(404, "Invoice not found.");
  if (invoice.status !== "ready") fail(400, "Send Invoice is available only when the invoice is Ready.");
  const company = db.prepare("SELECT name FROM companies WHERE id = ?").get(invoice.company_id);
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare("UPDATE invoices SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ?").run(now, now, invoice.id);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "invoice.send",
      targetType: "invoice",
      targetId: invoice.id,
      before: auditInvoice(invoice, company?.name || ""),
      after: auditInvoice({ ...invoice, status: "sent" }, company?.name || ""),
    });
  })();
  return adminInvoice(db, invoice.id);
}

function visibleToClient(invoice, companyId) {
  return Boolean(invoice && invoice.company_id === companyId && CLIENT_VISIBLE.has(invoice.status));
}

export function clientInvoices(db, companyId) {
  const rows = db
    .prepare(
      `SELECT * FROM invoices
       WHERE company_id = ? AND status IN ('sent', 'payment_submitted', 'paid')
       ORDER BY week_ending DESC, invoice_number`,
    )
    .all(companyId);
  return { invoices: rows.map((invoice) => presentInvoice(db, invoice, { ids: false, companyId: false })) };
}

export function clientInvoice(db, companyId, id) {
  const invoice = loadInvoice(db, id);
  if (!visibleToClient(invoice, companyId)) fail(404, "Invoice not found.");
  return presentInvoice(db, invoice, { ids: false, companyId: false });
}

function parseMethod(value) {
  if (typeof value !== "string") fail(400, "Method must be ACH, check, or other.");
  const method = value.trim().toLowerCase();
  if (!METHOD_LABEL[method]) fail(400, "Method must be ACH, check, or other.");
  return method;
}

function parseAmount(value) {
  if (value == null || value === "") fail(400, "Amount is required.");
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string") fail(400, "Amount must be a dollar amount.");
  const cleaned = text.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    fail(400, "Amount must be a dollar amount with at most two decimal places.");
  }
  const amount = Number(cleaned);
  if (!(amount > 0)) fail(400, "Amount must be greater than zero.");
  if (amount > 1_000_000) fail(400, "Amount is too large.");
  return amount;
}

function parseReference(value) {
  if (typeof value !== "string") fail(400, "Reference is required.");
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) fail(400, "Reference is required.");
  if (cleaned.length > 80) fail(400, "Reference must be 80 characters or fewer.");
  return cleaned;
}

export function submitPayment(db, companyId, id, body) {
  const invoice = loadInvoice(db, id);
  if (!visibleToClient(invoice, companyId)) fail(404, "Invoice not found.");
  const input = pick(body, ["method", "amount", "reference", "date"]);
  if (invoice.status !== "sent") fail(400, "This invoice is not waiting for a payment notice.");
  const method = parseMethod(input.method);
  const amount = parseAmount(input.amount);
  const reference = parseReference(input.reference);
  if (!isValidISODate(input.date)) fail(400, "Date is not a real date.");
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO invoice_payments (
         id, invoice_id, method, amount, reference, paid_on, submitted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(crypto.randomUUID(), invoice.id, method, amount, reference, input.date, now);
    db.prepare("UPDATE invoices SET status = 'payment_submitted', updated_at = ? WHERE id = ?").run(now, invoice.id);
  })();
  return clientInvoice(db, companyId, invoice.id);
}

export function confirmPayment(db, id, actor) {
  const invoice = loadInvoice(db, id);
  if (!invoice) fail(404, "Invoice not found.");
  if (invoice.status !== "payment_submitted") {
    fail(400, "Confirm received is available only when a payment has been submitted.");
  }
  const payment = loadPayment(db, invoice.id);
  if (!payment) fail(400, "Confirm received is available only when a payment has been submitted.");
  const company = db.prepare("SELECT name FROM companies WHERE id = ?").get(invoice.company_id);
  const now = new Date().toISOString();
  const notice = {
    method: METHOD_LABEL[payment.method] || payment.method,
    amount: payment.amount,
    reference: payment.reference,
    date: payment.paid_on,
  };
  db.transaction(() => {
    db.prepare("UPDATE invoice_payments SET confirmed_at = ?, confirmed_by = ? WHERE id = ?").run(now, actor || "cli", payment.id);
    db.prepare("UPDATE invoices SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?").run(now, now, invoice.id);
    recordAdminAudit(db, {
      actor: actor || "cli",
      action: "invoice.confirm",
      targetType: "invoice",
      targetId: invoice.id,
      before: auditInvoice(invoice, company?.name || "", notice),
      after: auditInvoice({ ...invoice, status: "paid" }, company?.name || "", notice),
    });
  })();
  return adminInvoice(db, invoice.id);
}
