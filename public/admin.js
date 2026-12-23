import { locale, t, translateError, weekdayShort } from "./i18n.js";

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

/** Badge text for weekly overtime hours. Empty when the week is not over 40. */
export function overtimeBadgeLabel(overtimeHours) {
  const rounded = Math.round((Number(overtimeHours) + Number.EPSILON) * 100) / 100;
  if (!Number.isFinite(rounded) || rounded <= 0) return "";
  return t("Overtime {hours} h", { hours: formatHours(rounded) });
}

function formatWhen(iso) {
  return new Intl.DateTimeFormat(locale(), {
    timeZone: "America/Chicago",
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function punchMapUrl(latitude, longitude) {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

function locationCaptured(location) {
  return Boolean(
    location &&
      location.status === "captured" &&
      location.latitude != null &&
      location.longitude != null &&
      Number.isFinite(Number(location.latitude)) &&
      Number.isFinite(Number(location.longitude)),
  );
}

function accuracyLabel(location) {
  if (location?.accuracy == null || location.accuracy === "") return "";
  const meters = Number(location.accuracy);
  if (!Number.isFinite(meters) || meters < 0) return "";
  return ` ${t("±{meters} m", { meters: Math.round(meters) })}`;
}

function locationLine(label, location) {
  const line = document.createElement("p");
  line.className = "loc-line";
  const placeLabel = t(label);
  if (!locationCaptured(location)) {
    const reason = location?.reason ? ` (${translateError(location.reason)})` : "";
    line.textContent = t("{label}: No location{reason}", { label: placeLabel, reason });
    return line;
  }
  line.append(`${placeLabel}: `);
  const link = document.createElement("a");
  link.href = punchMapUrl(location.latitude, location.longitude);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = t("Map");
  line.append(link);
  const accuracy = accuracyLabel(location);
  if (accuracy) line.append(accuracy);
  return line;
}

function dayTable(days) {
  const table = document.createElement("table");
  table.className = "week-table";
  const head = document.createElement("tr");
  const body = document.createElement("tr");
  for (const day of days) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = weekdayShort(day.day);
    const td = document.createElement("td");
    td.textContent = formatHours(day.hours);
    head.append(th);
    body.append(td);
  }
  const total = document.createElement("tr");
  const totalCell = document.createElement("td");
  totalCell.colSpan = days.length;
  const parts = days.map((day) => `${weekdayShort(day.day)} ${formatHours(day.hours)}`).join(" · ");
  totalCell.textContent = `${t("Day total")} ${parts}`;
  total.append(totalCell);
  const thead = document.createElement("thead");
  const tbody = document.createElement("tbody");
  const tfoot = document.createElement("tfoot");
  thead.append(head);
  tbody.append(body);
  tfoot.append(total);
  table.append(thead, tbody, tfoot);
  return table;
}

function chicagoWall(iso) {
  if (!iso) return "";
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of fmt.formatToParts(new Date(iso))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  if (parts.hour === "24") parts.hour = "00";
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function chicagoWallToIso(wall) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(wall || "");
  if (!match) return null;
  const desired = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]));
  let guess = desired;
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  for (let step = 0; step < 4; step += 1) {
    const parts = {};
    for (const part of fmt.formatToParts(new Date(guess))) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    const hour = parts.hour === "24" ? 0 : Number(parts.hour);
    const got = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), hour, Number(parts.minute));
    if (got === desired) break;
    guess += desired - got;
  }
  return new Date(guess).toISOString();
}

function punchItem(punch, actions) {
  const item = document.createElement("li");
  item.className = "punch";
  const when = document.createElement("p");
  when.className = "punch-when";
  when.textContent = `${formatWhen(punch.clockInAt)} – ${formatWhen(punch.clockOutAt)}`;
  const hours = document.createElement("p");
  hours.className = "punch-hours";
  hours.textContent = t("{hours} h", { hours: formatHours(punch.hours) });
  item.append(
    when,
    hours,
    locationLine("In", punch.clockInLocation),
    locationLine("Out", punch.clockOutLocation),
  );
  if (punch.clockInAddress) {
    const site = document.createElement("p");
    site.className = "loc-line";
    site.textContent = t("Work site: {address}", { address: punch.clockInAddress });
    item.append(site);
  }
  if (!actions?.correct) return item;
  const inn = document.createElement("input");
  inn.type = "datetime-local";
  inn.className = "correct-in";
  inn.value = chicagoWall(punch.clockInAt);
  const out = document.createElement("input");
  out.type = "datetime-local";
  out.className = "correct-out";
  out.value = chicagoWall(punch.clockOutAt);
  const reason = document.createElement("input");
  reason.className = "correct-reason";
  reason.maxLength = 500;
  reason.placeholder = t("Why this time changed");
  reason.required = true;
  const save = document.createElement("button");
  save.type = "button";
  save.className = "ghost";
  save.textContent = t("Fix hours");
  save.dataset.correctPunch = punch.id;
  const inLabel = document.createElement("label");
  inLabel.textContent = t("Clock in");
  inLabel.append(inn);
  const outLabel = document.createElement("label");
  outLabel.textContent = t("Clock out");
  outLabel.append(out);
  const reasonLabel = document.createElement("label");
  reasonLabel.textContent = t("Reason");
  reasonLabel.append(reason);
  item.append(inLabel, outLabel, reasonLabel, save);
  return item;
}

export function renderAdminBoard(root, empty, payload, actions) {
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
    section.append(heading);
    const packetLink = document.createElement("a");
    packetLink.className = "ghost packet-link";
    packetLink.href = `/admin/workers/${encodeURIComponent(employee.id)}`;
    packetLink.textContent = t("New-hire packet");
    section.append(packetLink);
    const badge = overtimeBadgeLabel(employee.overtime);
    if (badge) {
      const flag = document.createElement("p");
      flag.className = "ot-flag";
      flag.dataset.overtime = String(employee.overtime);
      flag.textContent = badge;
      section.append(flag);
    }
    const person = document.createElement("p");
    person.className = "hint";
    person.textContent = t("This person this week: regular {regular}, overtime {overtime}, total {total}.", {
      regular: formatHours(employee.regular),
      overtime: formatHours(employee.overtime),
      total: formatHours(employee.total),
    });
    section.append(person);
    for (const project of employee.projects) {
      const block = document.createElement("div");
      block.className = "admin-project";
      const title = document.createElement("h3");
      title.textContent = project.projectName;
      const foreman = document.createElement("p");
      foreman.textContent = project.foreman
        ? t("Foreman: {name}", { name: project.foreman })
        : t("Foreman: not submitted");
      const approval = document.createElement("p");
      const state = project.approval?.status;
      if (state === "approved") {
        approval.textContent = t("Approved by {company} on {when}.", {
          company: project.approval.companyName,
          when: formatWhen(project.approval.approvedAt),
        });
      } else if (state === "flagged") {
        approval.className = "form-error";
        approval.textContent = t("Flagged by {company} on {when}. {note}", {
          company: project.approval.companyName,
          when: formatWhen(project.approval.flaggedAt),
          note: project.approval.note,
        });
      } else if (state === "needs_signature") {
        approval.textContent = t("The office changed these hours. A new signature is needed.");
      } else if (state === "waiting") {
        approval.textContent = t("Approval: waiting");
      } else {
        approval.textContent = t("Approval: not submitted");
      }
      const totals = document.createElement("p");
      totals.className = "admin-split";
      totals.textContent = t("Regular {regular} · Overtime {overtime} · Total {total}", {
        regular: formatHours(project.regular),
        overtime: formatHours(project.overtime),
        total: formatHours(project.total),
      });
      const list = document.createElement("ul");
      list.className = "punch-log";
      for (const punch of project.punches) list.append(punchItem(punch, actions));
      block.append(title, foreman, approval, dayTable(project.days), totals, list);
      if (actions?.approve && project.inHouse && state === "waiting" && project.timesheetId) {
        const password = document.createElement("input");
        password.type = "password";
        password.className = "approve-password";
        password.autocomplete = "current-password";
        const label = document.createElement("label");
        label.textContent = t("Your password");
        label.append(password);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "primary-dark";
        button.textContent = "Approve";
        button.textContent = t("Approve");
        button.dataset.approveSheet = project.timesheetId;
        block.append(label, button);
      }
      section.append(block);
    }
    root.append(section);
  }
}
