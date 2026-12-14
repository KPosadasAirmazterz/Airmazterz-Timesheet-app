import { t, weekdayShort } from "./i18n.js";

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function formatMoney(value) {
  return Number(value).toFixed(2);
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
        const billed = worker.lineTotal == null ? "" : ` ${t("Billed {amount}.", { amount: formatMoney(worker.lineTotal) })}`;
        line.textContent = `${t("{name}: regular {regular}, overtime {overtime}, total {total}.", {
          name: worker.name,
          regular: formatHours(worker.regular),
          overtime: formatHours(worker.overtime),
          total: formatHours(worker.total),
        })}${billed}`;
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
