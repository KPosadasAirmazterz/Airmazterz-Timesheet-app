function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function formatWhen(iso) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

function formatPlace(location) {
  if (!location || location.status !== "captured" || location.latitude == null || location.longitude == null) {
    const reason = location?.reason ? ` (${location.reason})` : "";
    return `No location${reason}`;
  }
  return `${Number(location.latitude).toFixed(5)}, ${Number(location.longitude).toFixed(5)}`;
}

function dayTable(days) {
  const table = document.createElement("table");
  table.className = "week-table";
  const head = document.createElement("tr");
  const body = document.createElement("tr");
  for (const day of days) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = day.day;
    const td = document.createElement("td");
    td.textContent = formatHours(day.hours);
    head.append(th);
    body.append(td);
  }
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  thead.append(head);
  tbody.append(body);
  table.append(thead, tbody);
  return table;
}

function punchItem(punch) {
  const item = document.createElement("li");
  item.className = "punch";
  const when = document.createElement("p");
  when.className = "punch-when";
  when.textContent = `${formatWhen(punch.clockInAt)} – ${formatWhen(punch.clockOutAt)}`;
  const hours = document.createElement("p");
  hours.className = "punch-hours";
  hours.textContent = `${formatHours(punch.hours)} h`;
  const clockIn = document.createElement("p");
  clockIn.className = "loc-line";
  clockIn.textContent = `In: ${formatPlace(punch.clockInLocation)}`;
  const clockOut = document.createElement("p");
  clockOut.className = "loc-line";
  clockOut.textContent = `Out: ${formatPlace(punch.clockOutLocation)}`;
  item.append(when, hours, clockIn, clockOut);
  return item;
}

export function renderAdminBoard(root, empty, payload) {
  root.replaceChildren();
  const employees = payload?.employees || [];
  empty.hidden = employees.length > 0;
  for (const employee of employees) {
    const section = document.createElement("section");
    section.className = "card";
    const heading = document.createElement("h2");
    const profile = document.createElement("a");
    profile.className = "text-button";
    profile.href = `/admin#worker=${encodeURIComponent(employee.id)}`;
    profile.textContent = employee.name;
    heading.append(profile);
    const person = document.createElement("p");
    person.className = "hint";
    person.textContent = `This person this week: regular ${formatHours(employee.regular)}, overtime ${formatHours(employee.overtime)}, total ${formatHours(employee.total)}.`;
    section.append(heading, person);
    for (const project of employee.projects) {
      const block = document.createElement("div");
      block.className = "admin-project";
      const title = document.createElement("h3");
      title.textContent = project.projectName;
      const foreman = document.createElement("p");
      foreman.textContent = project.foreman ? `Foreman: ${project.foreman}` : "Foreman: not submitted";
      const totals = document.createElement("p");
      totals.className = "admin-split";
      totals.textContent = `Regular ${formatHours(project.regular)} · Overtime ${formatHours(project.overtime)} · Total ${formatHours(project.total)}`;
      const list = document.createElement("ul");
      list.className = "punch-log";
      for (const punch of project.punches) list.append(punchItem(punch));
      block.append(title, foreman, dayTable(project.days), totals, list);
      section.append(block);
    }
    root.append(section);
  }
}
