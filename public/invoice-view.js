import { t, weekdayShort } from "./i18n.js";

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function formatMoney(value) {
  return `$${Number(value).toFixed(2)}`;
}

function formatPercent(value) {
  const rounded = Math.round((Number(value) + Number.EPSILON) * 10) / 10;
  if (!Number.isFinite(rounded)) return "—";
  return rounded.toFixed(1);
}

function hoursText(label, row) {
  const paragraph = document.createElement("p");
  paragraph.className = "admin-split";
  paragraph.textContent = t(label, {
    regular: formatHours(row.regular),
    overtime: formatHours(row.overtime),
    total: formatHours(row.total),
    name: row.labelName || "",
  });
  return paragraph;
}

function cell(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function dayHeading(day) {
  const [, month, date] = day.date.split("-");
  return `${weekdayShort(day.day)} ${month}/${date}`;
}

function dayTable(rows, { weekHeader, corner }) {
  const table = document.createElement("table");
  table.className = "week-table";
  const days = rows[0]?.days || [];
  const head = document.createElement("tr");
  head.append(cell("th", corner));
  for (const day of days) head.append(cell("th", dayHeading(day)));
  if (weekHeader) head.append(cell("th", t("Week")));
  const body = document.createElement("tbody");
  for (const row of rows) {
    if (row.totalRow) continue;
    const tr = document.createElement("tr");
    const name = cell("th", row.name);
    name.scope = "row";
    tr.append(name);
    for (const day of row.days) tr.append(cell("td", formatHours(day.hours)));
    if (weekHeader) tr.append(cell("td", formatHours(row.total)));
    body.append(tr);
  }
  const total = rows.find((row) => row.totalRow) || {
    days: days.map((day) => ({ ...day, hours: 0 })),
    total: 0,
  };
  const footRow = document.createElement("tr");
  const label = cell("th", t("Day total"));
  label.scope = "row";
  footRow.append(label);
  for (const day of total.days) footRow.append(cell("td", formatHours(day.hours)));
  if (weekHeader) footRow.append(cell("td", formatHours(total.total)));
  const tfoot = document.createElement("tfoot");
  tfoot.append(footRow);
  const thead = document.createElement("thead");
  thead.append(head);
  table.append(thead, body, tfoot);
  const scroller = document.createElement("div");
  scroller.className = "invoice-scroll";
  scroller.append(table);
  return scroller;
}

function moneyCell(amount, missingText) {
  const td = document.createElement("td");
  if (amount == null) {
    td.append(document.createTextNode("—"));
    if (missingText) {
      const note = document.createElement("span");
      note.className = "invoice-missing";
      note.textContent = missingText;
      td.append(note);
    }
    return td;
  }
  td.textContent = formatMoney(amount);
  return td;
}

function percentCell(row) {
  const td = document.createElement("td");
  if (row.marginPercent == null) {
    td.textContent = "—";
    return td;
  }
  td.append(document.createTextNode(`${formatPercent(row.marginPercent)}%`));
  if (row.belowTarget) {
    const flag = document.createElement("span");
    flag.className = "target-flag";
    flag.textContent = t("Below 25% target");
    td.append(flag);
  }
  return td;
}

function totalMoneyRow(label, row) {
  const tr = document.createElement("tr");
  tr.className = row.belowTarget ? "money-total below-target" : "money-total";
  const name = cell("th", label);
  name.scope = "row";
  tr.append(name);
  tr.append(moneyCell(row.pay, null));
  tr.append(moneyCell(row.billed, null));
  tr.append(moneyCell(row.margin, null));
  tr.append(percentCell(row));
  return tr;
}

function excludedRow(count) {
  const tr = document.createElement("tr");
  tr.className = "money-note";
  const td = cell(
    "td",
    count === 1
      ? t("1 line excluded from gross margin.")
      : t("{count} lines excluded from gross margin.", { count }),
  );
  td.colSpan = 5;
  tr.append(td);
  return tr;
}

function marginTable(payload) {
  const table = document.createElement("table");
  table.className = "week-table invoice-margin";
  table.id = "invoice-margin";
  const head = document.createElement("tr");
  for (const label of ["Worker", "Pay", "Billed", "Gross margin", "Gross margin %"]) {
    head.append(cell("th", t(label)));
  }
  const thead = document.createElement("thead");
  thead.append(head);
  const body = document.createElement("tbody");
  for (const company of payload.companies) {
    const group = document.createElement("tr");
    group.className = "money-group";
    const title = cell("th", company.companyName || t("Unassigned"));
    title.colSpan = 5;
    title.scope = "colgroup";
    group.append(title);
    body.append(group);
    for (const project of company.projects) {
      for (const worker of project.workers) {
        const tr = document.createElement("tr");
        if (worker.belowTarget) tr.className = "below-target";
        const name = cell("th", worker.name);
        name.scope = "row";
        const where = document.createElement("span");
        where.className = "invoice-missing";
        where.textContent = project.projectName;
        name.append(where);
        tr.append(name);
        tr.append(moneyCell(worker.pay, worker.pay == null ? t("No pay rate") : null));
        tr.append(moneyCell(worker.lineTotal, worker.lineTotal == null ? t("No bill rate") : null));
        tr.append(moneyCell(worker.margin, null));
        tr.append(percentCell(worker));
        body.append(tr);
      }
    }
    body.append(totalMoneyRow(t("Company total"), company));
    if (company.excludedCount) body.append(excludedRow(company.excludedCount));
  }
  const tfoot = document.createElement("tfoot");
  tfoot.append(totalMoneyRow(t("Grand total"), payload.grand));
  if (payload.grand.excludedCount) tfoot.append(excludedRow(payload.grand.excludedCount));
  table.append(thead, body, tfoot);
  const scroller = document.createElement("div");
  scroller.className = "invoice-scroll";
  scroller.append(table);
  return scroller;
}

function appendWorkerMoney(line, worker) {
  const bits = [];
  if (worker.pay == null) bits.push(`${t("No pay rate")}.`);
  else bits.push(t("Pay {amount}.", { amount: formatMoney(worker.pay) }));
  if (worker.lineTotal == null) bits.push(`${t("No bill rate")}.`);
  else bits.push(t("Billed {amount}.", { amount: formatMoney(worker.lineTotal) }));
  if (worker.margin != null) {
    bits.push(
      t("Gross margin {amount} ({percent}%).", {
        amount: formatMoney(worker.margin),
        percent: formatPercent(worker.marginPercent),
      }),
    );
  }
  if (bits.length) line.append(document.createTextNode(`${bits.join(" ")} `));
  if (worker.belowTarget) {
    const flag = document.createElement("strong");
    flag.className = "target-flag";
    flag.textContent = t("Below 25% target");
    line.append(flag);
  }
}

export function renderInvoice(root, payload) {
  root.replaceChildren();
  const summary = document.createElement("div");
  summary.className = "admin-project";
  summary.id = "week-summary";
  const heading = document.createElement("h2");
  heading.textContent = t("Week summary");
  summary.append(heading);
  summary.append(hoursText("Grand total: regular {regular}, overtime {overtime}, total {total}.", payload.grand));
  for (const company of payload.companies) {
    summary.append(
      hoursText("Company total, {name}: regular {regular}, overtime {overtime}, total {total}.", {
        ...company,
        labelName: company.companyName || t("Unassigned"),
      }),
    );
    for (const project of company.projects) {
      summary.append(
        hoursText("Project total, {name}: regular {regular}, overtime {overtime}, total {total}.", {
          ...project,
          labelName: project.projectLabel,
        }),
      );
    }
  }
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = t("Gross margin does not include payroll taxes or workers' comp.");
  summary.append(hint, marginTable(payload));
  summary.append(
    dayTable([{ days: payload.grand.days, total: payload.grand.total, totalRow: true }], {
      weekHeader: true,
      corner: t("All projects"),
    }),
  );
  root.append(summary);

  for (const company of payload.companies) {
    for (const project of company.projects) {
      const block = document.createElement("div");
      block.className = "admin-project";
      const title = document.createElement("h3");
      title.textContent = project.projectLabel;
      block.append(title);
      for (const worker of project.workers) {
        const line = document.createElement("p");
        if (worker.belowTarget) line.className = "below-target";
        line.append(
          document.createTextNode(
            `${t("{name}: regular {regular}, overtime {overtime}, total {total}.", {
              name: worker.name,
              regular: formatHours(worker.regular),
              overtime: formatHours(worker.overtime),
              total: formatHours(worker.total),
            })} `,
          ),
        );
        appendWorkerMoney(line, worker);
        block.append(line);
      }
      block.append(
        dayTable(
          [...project.workers, { days: project.days, total: project.total, totalRow: true }],
          { weekHeader: true, corner: t("Worker") },
        ),
      );
      root.append(block);
    }
  }
}
