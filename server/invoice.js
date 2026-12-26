import { adminActor, recordAdminAudit } from "./audit.js";
import { round2, emptyDays } from "./hours.js";
import { summarizeWithLunch } from "./lunch.js";
import { projectLabel } from "./labels.js";
import { addDays, weekBounds, weekEndingForInstant, weekStartForEnding } from "./time.js";

/** Overtime is billed and paid at 1.5× the hourly rate. Ported from the weekly invoice work. */
export const OVERTIME_MULTIPLIER = 1.5;

/** Owner target for gross margin. A line or total under this percent is flagged. */
export const MARGIN_TARGET_PERCENT = 25;

const CSV_MONEY_HEADERS = ["Pay", "Billed", "Gross margin", "Gross margin %"];

const CSV_HEADERS = [
  "Week ending",
  "Worker",
  "Project",
  "Company",
  "Site address",
  "Regular hours",
  "Overtime hours",
  "Total hours",
  "Pay rate",
  "Bill rate",
];

const FORMULA_PREFIX = /^[=+\-@]/;

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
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

function round1(value) {
  return Math.round((Number(value) + Number.EPSILON) * 10) / 10;
}

/**
 * Regular hours at the pay rate, overtime hours at 1.5× that rate.
 * Same cent rounding as priceLine.
 */
export function payLine(regularHours, overtimeHours, payRate) {
  const priced = priceLine(regularHours, overtimeHours, payRate);
  return {
    rate: priced.rate,
    overtimeRate: priced.overtimeRate,
    regularAmount: priced.regularAmount,
    overtimeAmount: priced.overtimeAmount,
    pay: priced.lineTotal,
  };
}

/**
 * Gross margin only: billed minus pay. Payroll taxes and workers' comp are not included.
 * Percent is one decimal. Missing either amount leaves margin unset.
 */
export function grossMargin(billed, pay) {
  if (billed == null || pay == null) {
    return { margin: null, marginPercent: null, belowTarget: false };
  }
  const margin = round2(Number(billed) - Number(pay));
  if (!(Number(billed) > 0)) {
    return { margin, marginPercent: null, belowTarget: false };
  }
  const marginPercent = round1((margin / Number(billed)) * 100);
  return {
    margin,
    marginPercent,
    belowTarget: marginPercent < MARGIN_TARGET_PERCENT,
  };
}

function dayLabel(day) {
  const [, month, date] = day.date.split("-");
  return `${day.day} ${month}/${date}`;
}

function blankDays(weekStart, weekEnding) {
  return emptyDays(weekStart, weekEnding).map((day) => ({
    day: day.day,
    date: day.date,
    label: dayLabel(day),
    hours: 0,
  }));
}

function emptyMoney() {
  return { pay: null, billed: null, margin: null, marginBilled: null, excludedCount: 0 };
}

function zeroTotals(weekStart, weekEnding) {
  return { regular: 0, overtime: 0, total: 0, days: blankDays(weekStart, weekEnding), ...emptyMoney() };
}

function addMoney(target, money) {
  if (money.pay != null) target.pay = target.pay == null ? round2(money.pay) : round2(target.pay + money.pay);
  if (money.billed != null) {
    target.billed = target.billed == null ? round2(money.billed) : round2(target.billed + money.billed);
  }
  if (money.margin != null) {
    target.margin = target.margin == null ? round2(money.margin) : round2(target.margin + money.margin);
    const base = money.marginBilled == null ? 0 : money.marginBilled;
    target.marginBilled = target.marginBilled == null ? round2(base) : round2(target.marginBilled + base);
  }
  target.excludedCount += money.excludedCount || 0;
}

function moneyOfLine(line) {
  const complete = line.margin != null;
  return {
    pay: line.pay,
    billed: line.lineTotal,
    margin: line.margin,
    marginBilled: complete ? line.lineTotal : null,
    excludedCount: complete ? 0 : 1,
  };
}

function moneyOfRollup(node) {
  return {
    pay: node.pay,
    billed: node.billed,
    margin: node.margin,
    marginBilled: node.marginBilled,
    excludedCount: node.excludedCount,
  };
}

function sealMoney(node) {
  if (node.margin == null || !(node.marginBilled > 0)) node.marginPercent = null;
  else node.marginPercent = round1((node.margin / node.marginBilled) * 100);
  node.belowTarget = node.marginPercent != null && node.marginPercent < MARGIN_TARGET_PERCENT;
  delete node.marginBilled;
}

function addInto(target, source) {
  target.regular = round2(target.regular + source.regular);
  target.overtime = round2(target.overtime + source.overtime);
  target.total = round2(target.total + source.total);
  for (let index = 0; index < target.days.length; index += 1) {
    target.days[index].hours = round2(target.days[index].hours + source.days[index].hours);
  }
}

function hoursFrom(summary) {
  return {
    regular: summary.regular,
    overtime: summary.overtime,
    total: summary.total,
    days: summary.days.map((day) => ({
      day: day.day,
      date: day.date,
      label: dayLabel(day),
      hours: day.hours,
    })),
  };
}

function siteAddress(row) {
  return [row.company_address, row.company_city]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter(Boolean)
    .join(", ");
}

function tradeBillRate(rates, trade) {
  if (!rates?.length) return null;
  const wanted = String(trade || "").trim().toLowerCase();
  if (wanted) {
    const match = rates.find((row) => String(row.trade || "").trim().toLowerCase() === wanted);
    if (match) return match.rate;
  }
  if (rates.length === 1) return rates[0].rate;
  return null;
}

function effectiveBillRate(row, tradeRates) {
  if (row.project_bill_rate != null) return row.project_bill_rate;
  if (row.company_bill_rate != null) return row.company_bill_rate;
  return tradeBillRate(tradeRates.get(row.company_id), row.employee_trade);
}

function companyTradeRates(db) {
  const rows = db
    .prepare("SELECT company_id, trade, hourly_rate AS rate FROM company_bill_rates ORDER BY company_id, position")
    .all();
  const byCompany = new Map();
  for (const row of rows) {
    if (!byCompany.has(row.company_id)) byCompany.set(row.company_id, []);
    byCompany.get(row.company_id).push(row);
  }
  return byCompany;
}

function readSelection(query, now) {
  const rawWeek = query?.weekEnding;
  const rawCompany = query?.companyId;
  if (rawWeek != null && rawWeek !== "" && typeof rawWeek !== "string") {
    throw httpError(400, "Week ending must be the Friday that ends the week, or the Sunday of an earlier Monday–Sunday week.");
  }
  if (rawCompany != null && rawCompany !== "" && typeof rawCompany !== "string") {
    throw httpError(400, "Company not found.");
  }
  const weekEnding = rawWeek ? rawWeek : weekEndingForInstant(now);
  if (!weekBounds(weekEnding)) {
    throw httpError(400, "Week ending must be the Friday that ends the week, or the Sunday of an earlier Monday–Sunday week.");
  }
  const companyId = rawCompany || null;
  return { weekEnding, companyId };
}

function punchesInWeek(db, weekEnding) {
  const rangeStart = `${addDays(weekEnding, -8)}T00:00:00.000Z`;
  const rangeEnd = `${addDays(weekEnding, 2)}T00:00:00.000Z`;
  return db
    .prepare(
      `SELECT p.id, p.employee_id, p.project_id, p.clock_in_at, p.clock_out_at, p.hours,
              e.display_name AS employee_name, e.trade AS employee_trade,
              pr.name AS project_name, pr.bill_rate AS project_bill_rate, pr.company_id,
              c.name AS company_name, c.address AS company_address, c.city AS company_city,
              c.bill_rate AS company_bill_rate, pr.time_zone AS time_zone
       FROM punches p
       JOIN employees e ON e.id = p.employee_id
       JOIN projects pr ON pr.id = p.project_id
       LEFT JOIN companies c ON c.id = pr.company_id
       WHERE p.clock_out_at IS NOT NULL
         AND p.clock_in_at >= ?
         AND p.clock_in_at < ?`,
    )
    .all(rangeStart, rangeEnd);
}

function currentPayRates(db, day) {
  const rows = db
    .prepare(
      `SELECT employee_id, hourly_rate FROM pay_rates
       WHERE effective_date <= ?
       ORDER BY employee_id, effective_date DESC, created_at DESC`,
    )
    .all(day);
  const rates = new Map();
  for (const row of rows) {
    if (!rates.has(row.employee_id)) rates.set(row.employee_id, row.hourly_rate);
  }
  return rates;
}

function compareText(left, right) {
  return String(left || "").localeCompare(String(right || ""), "en", { sensitivity: "base" });
}

function workerLines(db, punches, weekEnding, companyId, payRates, tradeRates) {
  const byEmployee = new Map();
  for (const punch of punches) {
    if (!byEmployee.has(punch.employee_id)) byEmployee.set(punch.employee_id, []);
    byEmployee.get(punch.employee_id).push(punch);
  }
  const lines = [];
  for (const [employeeId, employeePunches] of byEmployee) {
    const projects = new Map();
    for (const punch of employeePunches) {
      if (!projects.has(punch.project_id)) projects.set(punch.project_id, punch);
    }
    for (const project of projects.values()) {
      if (companyId && project.company_id !== companyId) continue;
      // All of this worker's punches, including other companies, so weekly overtime
      // still starts after 40 hours across every project.
      const summary = summarizeWithLunch(db, employeeId, employeePunches, weekEnding, project.project_id);
      if (summary.total <= 0) continue;
      const payRate = payRates.has(employeeId) ? payRates.get(employeeId) : null;
      const paid = payRate == null ? null : payLine(summary.regular, summary.overtime, payRate);
      const billRate = effectiveBillRate(project, tradeRates);
      const priced = billRate == null ? null : priceLine(summary.regular, summary.overtime, billRate);
      const margin = grossMargin(priced ? priced.lineTotal : null, paid ? paid.pay : null);
      const address = siteAddress(project);
      const companyName = project.company_name || "";
      lines.push({
        employeeId,
        name: project.employee_name,
        projectId: project.project_id,
        projectName: project.project_name,
        projectLabel: projectLabel({
          name: project.project_name,
          companyName,
          companyAddress: project.company_address,
          companyCity: project.company_city,
        }),
        companyId: project.company_id || null,
        companyName,
        siteAddress: address,
        ...hoursFrom(summary),
        payRate,
        pay: paid ? paid.pay : null,
        billRate: priced ? priced.rate : null,
        overtimeRate: priced ? priced.overtimeRate : null,
        regularAmount: priced ? priced.regularAmount : null,
        overtimeAmount: priced ? priced.overtimeAmount : null,
        lineTotal: priced ? priced.lineTotal : null,
        margin: margin.margin,
        marginPercent: margin.marginPercent,
        belowTarget: margin.belowTarget,
      });
    }
  }
  return lines;
}

function rollUp(lines, weekStart, weekEnding, companyId, db) {
  const companyMap = new Map();
  for (const line of lines) {
    const key = line.companyId || "";
    if (!companyMap.has(key)) {
      companyMap.set(key, {
        companyId: line.companyId,
        companyName: line.companyName,
        ...zeroTotals(weekStart, weekEnding),
        projects: new Map(),
      });
    }
    const company = companyMap.get(key);
    if (!company.projects.has(line.projectId)) {
      company.projects.set(line.projectId, {
        projectId: line.projectId,
        projectName: line.projectName,
        projectLabel: line.projectLabel,
        companyId: line.companyId,
        companyName: line.companyName,
        siteAddress: line.siteAddress,
        ...zeroTotals(weekStart, weekEnding),
        workers: [],
      });
    }
    const project = company.projects.get(line.projectId);
    project.workers.push(line);
    addInto(project, line);
  }

  let companies = [...companyMap.values()];
  if (companyId && !companies.some((company) => company.companyId === companyId)) {
    const row = db.prepare("SELECT id, name FROM companies WHERE id = ?").get(companyId);
    companies.push({
      companyId: row.id,
      companyName: row.name,
      ...zeroTotals(weekStart, weekEnding),
      projects: new Map(),
    });
  }

  companies.sort((a, b) => {
    if (Boolean(a.companyId) !== Boolean(b.companyId)) return a.companyId ? -1 : 1;
    return compareText(a.companyName, b.companyName) || compareText(a.companyId, b.companyId);
  });

  const grand = zeroTotals(weekStart, weekEnding);
  for (const company of companies) {
    company.projects = [...company.projects.values()].sort(
      (a, b) => compareText(a.projectName, b.projectName) || compareText(a.projectId, b.projectId),
    );
    for (const project of company.projects) {
      project.workers.sort((a, b) => compareText(a.name, b.name) || compareText(a.employeeId, b.employeeId));
      addInto(company, project);
      for (const worker of project.workers) addMoney(project, moneyOfLine(worker));
      addMoney(company, moneyOfRollup(project));
      sealMoney(project);
    }
    addInto(grand, company);
    addMoney(grand, moneyOfRollup(company));
    sealMoney(company);
  }
  sealMoney(grand);
  return { companies, grand };
}

/**
 * Read-only week totals for an admin invoice. Does not write punches, timesheets, or approvals.
 */
export function invoiceWeek(db, query = {}, now = new Date()) {
  const { weekEnding, companyId } = readSelection(query, now);
  if (companyId) {
    const company = db.prepare("SELECT id FROM companies WHERE id = ?").get(companyId);
    if (!company) throw httpError(400, "Company not found.");
  }
  const weekStart = weekStartForEnding(weekEnding);
  // Rate in effect on the week-ending date, so a mid-week raise applies to that week.
  const payRates = currentPayRates(db, weekEnding);
  const lines = workerLines(db, punchesInWeek(db, weekEnding), weekEnding, companyId, payRates, companyTradeRates(db));
  const { companies, grand } = rollUp(lines, weekStart, weekEnding, companyId, db);
  const companyChoices = db
    .prepare("SELECT id, name FROM companies ORDER BY name COLLATE NOCASE")
    .all()
    .map((row) => ({ id: row.id, name: row.name }));
  return {
    weekEnding,
    weekStart,
    timeZone: "America/Chicago",
    companyId,
    companyChoices,
    companies,
    grand,
  };
}

export function csvCell(value) {
  let text = value == null ? "" : String(value);
  if (FORMULA_PREFIX.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function plainNumber(value) {
  if (value == null || value === "") return "";
  return String(round2(value));
}

function plainPercent(value) {
  if (value == null || value === "") return "";
  return round1(value).toFixed(1);
}

function moneyCells(row) {
  const billed = Object.hasOwn(row, "billed") ? row.billed : row.lineTotal;
  return [plainNumber(row.pay), plainNumber(billed), plainNumber(row.margin), plainPercent(row.marginPercent)];
}

function detailCells(weekEnding, project, worker) {
  return [
    weekEnding,
    worker.name,
    project.projectName,
    project.companyName,
    project.siteAddress,
    plainNumber(worker.regular),
    plainNumber(worker.overtime),
    plainNumber(worker.total),
    plainNumber(worker.payRate),
    plainNumber(worker.billRate),
    ...worker.days.map((day) => plainNumber(day.hours)),
    ...moneyCells(worker),
  ];
}

function totalCells(weekEnding, label, row) {
  return [
    weekEnding,
    label,
    row.projectName || "",
    row.companyName || "",
    row.siteAddress || "",
    plainNumber(row.regular),
    plainNumber(row.overtime),
    plainNumber(row.total),
    "",
    "",
    ...row.days.map((day) => plainNumber(day.hours)),
    ...moneyCells(row),
  ];
}

export function invoiceCsv(db, query, employee, now = new Date()) {
  const invoice = invoiceWeek(db, query, now);
  const headers = [...CSV_HEADERS, ...invoice.grand.days.map((day) => day.label), ...CSV_MONEY_HEADERS];
  const rows = [headers];
  for (const company of invoice.companies) {
    for (const project of company.projects) {
      for (const worker of project.workers) rows.push(detailCells(invoice.weekEnding, project, worker));
    }
  }
  for (const company of invoice.companies) {
    for (const project of company.projects) {
      rows.push(
        totalCells(invoice.weekEnding, "Project total", {
          projectName: project.projectName,
          companyName: project.companyName,
          siteAddress: project.siteAddress,
          regular: project.regular,
          overtime: project.overtime,
          total: project.total,
          days: project.days,
          pay: project.pay,
          billed: project.billed,
          margin: project.margin,
          marginPercent: project.marginPercent,
        }),
      );
    }
  }
  for (const company of invoice.companies) {
    rows.push(
      totalCells(invoice.weekEnding, "Company total", {
        companyName: company.companyName,
        regular: company.regular,
        overtime: company.overtime,
        total: company.total,
        days: company.days,
        pay: company.pay,
        billed: company.billed,
        margin: company.margin,
        marginPercent: company.marginPercent,
      }),
    );
  }
  rows.push(
    totalCells(invoice.weekEnding, "Grand total", {
      regular: invoice.grand.regular,
      overtime: invoice.grand.overtime,
      total: invoice.grand.total,
      days: invoice.grand.days,
      pay: invoice.grand.pay,
      billed: invoice.grand.billed,
      margin: invoice.grand.margin,
      marginPercent: invoice.grand.marginPercent,
    }),
  );
  const body = `${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
  recordAdminAudit(db, {
    actor: adminActor(employee),
    action: "invoice.csv",
    targetType: "week",
    targetId: invoice.weekEnding,
    before: null,
    after: {
      weekEnding: invoice.weekEnding,
      companyId: invoice.companyId,
      rowCount: rows.length - 1,
    },
  });
  return {
    filename: `airmazterz-week-${invoice.weekEnding}.csv`,
    body,
  };
}
