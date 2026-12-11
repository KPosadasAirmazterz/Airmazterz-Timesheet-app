export function formatMoney(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value));
}

export function formatInvoiceHours(value) {
  if (value == null || !Number.isFinite(Number(value))) return "—";
  return Number(value).toFixed(2);
}

const COLUMNS = ["Worker", "Job site", "Regular hours", "Overtime hours", "Rate", "Line total"];

export function invoiceTable(lines) {
  const table = document.createElement("table");
  table.className = "invoice-lines";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of COLUMNS) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    headRow.append(cell);
  }
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const line of lines || []) {
    const row = document.createElement("tr");
    const missing = line.rate == null;
    const cells = [
      line.worker,
      line.project,
      formatInvoiceHours(line.regularHours),
      formatInvoiceHours(line.overtimeHours),
      missing ? "Set a bill rate" : formatMoney(line.rate),
      line.lineTotal == null ? "—" : formatMoney(line.lineTotal),
    ];
    cells.forEach((text, index) => {
      const cell = document.createElement("td");
      cell.textContent = text;
      if (index === 4 && missing) cell.className = "rate-flag";
      row.append(cell);
    });
    body.append(row);
  }
  table.append(head, body);
  return table;
}

function invoiceCompact(lines) {
  const list = document.createElement("ul");
  list.className = "invoice-compact";
  for (const line of lines || []) {
    const item = document.createElement("li");
    const who = document.createElement("p");
    who.className = "punch-when";
    who.textContent = `${line.worker} · ${line.project}`;
    const hours = document.createElement("p");
    hours.textContent = `Regular ${formatInvoiceHours(line.regularHours)} · Overtime ${formatInvoiceHours(line.overtimeHours)}`;
    const money = document.createElement("p");
    const missing = line.rate == null;
    money.textContent = missing ? "Set a bill rate" : `Rate ${formatMoney(line.rate)} · Line total ${formatMoney(line.lineTotal)}`;
    if (missing) money.className = "rate-flag";
    item.append(who, hours, money);
    list.append(item);
  }
  return list;
}

export function invoiceFigures(invoice) {
  const wrap = document.createElement("div");
  wrap.className = "invoice-details";
  wrap.append(invoiceCompact(invoice.lines), invoiceTable(invoice.lines));
  const total = document.createElement("p");
  total.className = "invoice-total";
  total.textContent = invoice.total == null ? "Invoice total: —" : `Invoice total: ${formatMoney(invoice.total)}`;
  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = "Overtime is billed at 1.5× the bill rate.";
  wrap.append(total, note);
  return wrap;
}
