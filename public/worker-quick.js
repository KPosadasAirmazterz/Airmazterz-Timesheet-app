import { locale, t, weekdayShort } from "./i18n.js";
import { isFriday, isValidISODate, weekStartForEnding } from "./shared/dates.js";
import { formatPunchClock, formatPunchWhen } from "./shared/timezone.js";
import { renderMapPreview } from "./map-preview.js";

export function tradeText(trade) {
  const value = String(trade || "").trim();
  if (!value || value === "Unspecified") return t("Unspecified");
  return t(value);
}

const CHEVRON_DOWN = "M6 9l6 6 6-6";
const CHEVRON_UP = "M6 15l6-6 6 6";

function chevronIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", CHEVRON_DOWN);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2.4");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

function formatCalendar(iso) {
  if (!isValidISODate(iso)) return iso || "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat(locale(), {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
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

function formatClockTime(iso, timeZone) {
  return formatPunchClock(iso, timeZone, locale());
}

function formatPunchTime(iso, timeZone) {
  return formatPunchWhen(iso, timeZone, locale());
}

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function nameButton(person) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "name-link";
  button.dataset.workerToggle = person.id;
  button.textContent = person.name;
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "");
  return button;
}

function arrowButton(person) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "row-toggle";
  button.dataset.workerToggle = person.id;
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", t("Show details for {name}", { name: person.name }));
  button.append(chevronIcon());
  return button;
}

export function workerRow(person, statusNode, extraCopy) {
  const item = document.createElement("li");
  item.className = "worker-row";
  item.dataset.workerId = person.id;
  item.dataset.workerName = person.name;
  const head = document.createElement("div");
  head.className = "worker-row-head";
  const who = document.createElement("span");
  who.className = "worker-copy";
  who.append(nameButton(person));
  if (extraCopy) who.append(extraCopy);
  if (statusNode) who.append(statusNode);
  const drop = document.createElement("div");
  drop.className = "worker-drop";
  drop.id = `worker-drop-${person.id}-${Math.random().toString(36).slice(2, 8)}`;
  drop.hidden = true;
  const name = who.querySelector(".name-link");
  const arrow = arrowButton(person);
  name.setAttribute("aria-controls", drop.id);
  arrow.setAttribute("aria-controls", drop.id);
  head.append(who, arrow);
  item.append(head, drop);
  return item;
}

export function setRowOpen(row, open) {
  const drop = row.querySelector(".worker-drop");
  const name = row.querySelector(".name-link");
  const arrow = row.querySelector(".row-toggle");
  row.classList.toggle("open", open);
  drop.hidden = !open;
  name.setAttribute("aria-expanded", open ? "true" : "false");
  arrow.setAttribute("aria-expanded", open ? "true" : "false");
  arrow.setAttribute(
    "aria-label",
    t(open ? "Hide details for {name}" : "Show details for {name}", { name: row.dataset.workerName }),
  );
  const chevron = arrow.querySelector("path");
  if (chevron) chevron.setAttribute("d", open ? CHEVRON_UP : CHEVRON_DOWN);
}

function infoLine(label, value) {
  const line = document.createElement("p");
  line.className = "quick-line";
  const name = document.createElement("span");
  name.className = "hint";
  name.textContent = label;
  const text = document.createElement("span");
  text.textContent = value;
  line.append(name, text);
  return line;
}

function weekMetrics(week) {
  const box = document.createElement("div");
  box.className = "metrics";
  for (const [label, value, hot] of [
    [t("Regular"), week.regular, false],
    [t("Overtime"), week.overtime, Number(week.overtime) > 0],
    [t("Total"), week.total, false],
  ]) {
    const cell = document.createElement("div");
    if (hot) cell.className = "hot";
    const caption = document.createElement("span");
    caption.textContent = label;
    const amount = document.createElement("strong");
    amount.textContent = formatHours(value);
    cell.append(caption, amount);
    box.append(cell);
  }
  return box;
}

function weekLine(sheet) {
  const key = isFriday(sheet.weekEnding)
    ? "Saturday {start} through Friday {end}."
    : "Monday {start} through Sunday {end}.";
  return t(key, {
    start: formatCalendar(sheet.weekStart),
    end: formatCalendar(sheet.weekEnding),
  });
}

function weekRangeText(week) {
  const ending = week?.weekEnding || "";
  const start = isValidISODate(ending) ? weekStartForEnding(ending) : week?.weekStart || "";
  if (!start || !ending) return "";
  return `${formatCalendar(start)} – ${formatCalendar(ending)}`;
}

function weekTotals(sheet) {
  const line = document.createElement("p");
  line.className = "week-totals";
  line.textContent = t("Total {total} h · Regular {regular} · Overtime {overtime}", {
    total: formatHours(sheet.total),
    regular: formatHours(sheet.regular),
    overtime: formatHours(sheet.overtime),
  });
  return line;
}

export function weekPunchDays(days, options = {}) {
  const list = document.createElement("ul");
  list.className = "quick-days";
  for (const day of days || []) {
    const item = document.createElement("li");
    item.className = "quick-day";
    const label = document.createElement("span");
    label.className = "day-label";
    label.textContent = weekdayShort(day.day);
    const hours = document.createElement("span");
    hours.className = "day-hours";
    hours.textContent = formatHours(day.hours);
    item.append(label, hours);
    if (Number(day.lunchMinutes) > 0) {
      const lunch = document.createElement("p");
      lunch.className = "day-lunch";
      lunch.textContent = t("lunch −{minutes}m", { minutes: String(day.lunchMinutes) });
      item.append(lunch);
    }
    const punches = day.punches || [];
    if (punches.length) {
      const pairs = document.createElement("div");
      pairs.className = "quick-day-punches";
      for (const punch of punches) {
        const line = document.createElement("p");
        const out = punch.clockOutAt ? formatClockTime(punch.clockOutAt, punch.timeZone) : t("still in");
        const punchHours = punch.clockOutAt ? ` · ${formatHours(punch.hours)} h` : "";
        line.textContent = `${formatClockTime(punch.clockInAt, punch.timeZone)} – ${out}${punchHours}`;
        pairs.append(line);
        if (punch.clockInLocation) {
          pairs.append(renderMapPreview(punch.clockInLocation, { label: "In", siteCheck: punch.clockInSite }));
        }
        if (punch.clockOutAt && punch.clockOutLocation) {
          pairs.append(renderMapPreview(punch.clockOutLocation, { label: "Out", siteCheck: punch.clockOutSite }));
        }
        if (punch.editNote) {
          const mark = document.createElement("p");
          mark.className = "punch-edited";
          const badge = document.createElement("span");
          badge.className = "edited-mark";
          badge.textContent = t("edited");
          mark.append(badge);
          const detail = document.createElement("span");
          const when = punch.editedAt ? formatWhen(punch.editedAt) : "";
          detail.textContent = punch.editedBy
            ? t("{note} · {name} · {when}", { note: punch.editNote, name: punch.editedBy, when })
            : punch.editNote;
          mark.append(detail);
          pairs.append(mark);
        }
        if (typeof options.renderPunchActions === "function") {
          options.renderPunchActions(pairs, punch);
        }
      }
      item.append(pairs);
    }
    list.append(item);
  }
  return list;
}

export function fillWorkerDrop(drop, payload, options = {}) {
  drop.replaceChildren();
  drop.append(infoLine(t("Trade"), tradeText(payload.trade)));
  if (payload.assignedForeman) {
    drop.append(infoLine(t("Foreman"), payload.assignedForeman));
  }
  drop.append(infoLine(t("Phone"), payload.phone || t("No phone on file.")));
  const status = document.createElement("p");
  status.className = payload.onSite ? "worker-status on-site" : "hint";
  status.textContent = payload.onSite
    ? t("Clocked in at {when}", { when: formatPunchTime(payload.clockInAt, payload.timeZone) })
    : t("Assigned");
  drop.append(status);

  if (options.lunchEditor) {
    const lunchForm = document.createElement("form");
    lunchForm.className = "lunch-form";
    lunchForm.dataset.workerLunch = payload.id;
    const lunchLabel = document.createElement("label");
    lunchLabel.textContent = t("Lunch minutes");
    const lunchInput = document.createElement("input");
    lunchInput.type = "number";
    lunchInput.name = "minutes";
    lunchInput.min = "0";
    lunchInput.max = "240";
    lunchInput.step = "1";
    lunchInput.inputMode = "numeric";
    const current = Number(payload.lunchMinutes) || 0;
    lunchInput.value = current > 0 ? String(current) : "30";
    lunchLabel.append(lunchInput);
    const lunchSave = document.createElement("button");
    lunchSave.type = "submit";
    lunchSave.className = "ghost";
    lunchSave.textContent = t("Save lunch");
    const lunchOff = document.createElement("button");
    lunchOff.type = "button";
    lunchOff.className = "ghost";
    lunchOff.dataset.lunchOff = payload.id;
    lunchOff.textContent = t("Turn lunch off");
    const lunchHint = document.createElement("p");
    lunchHint.className = "hint";
    lunchHint.textContent = current > 0
      ? t("Lunch is {minutes} minutes a day, starting the previous week.", { minutes: String(current) })
      : t("Lunch is off.");
    lunchForm.append(lunchHint, lunchLabel, lunchSave, lunchOff);
    drop.append(lunchForm);
  }

  const hoursHeading = document.createElement("h3");
  hoursHeading.textContent = t("Hours this week");
  const week = payload.thisWeek || {};
  if (options.weekNav) {
    const nav = document.createElement("div");
    nav.className = "hours-week-nav";
    const prev = document.createElement("button");
    prev.type = "button";
    prev.className = "ghost";
    prev.textContent = t("Previous week");
    prev.dataset.companyHoursWeek = "prev";
    const next = document.createElement("button");
    next.type = "button";
    next.className = "ghost";
    next.textContent = t("Next week");
    next.dataset.companyHoursWeek = "next";
    const weekRange = document.createElement("p");
    weekRange.className = "hours-week-range";
    weekRange.textContent = weekRangeText(week);
    nav.append(prev, weekRange, next);
    drop.append(nav);
  }
  const weekHint = document.createElement("p");
  weekHint.className = "hint";
  weekHint.textContent = weekLine(week);
  drop.append(hoursHeading, weekHint);
  const hasPunches = (week.days || []).some((day) => (day.punches || []).length);
  if (Number(week.total) > 0 || hasPunches) {
    drop.append(weekPunchDays(week.days, options));
    if (Number(week.total) > 0) drop.append(weekMetrics(week));
  } else {
    const emptyHours = document.createElement("p");
    emptyHours.className = "hint";
    emptyHours.textContent = t("No hours this week.");
    drop.append(emptyHours);
  }

  const recentHeading = document.createElement("h3");
  recentHeading.textContent = t("Recent timesheets");
  drop.append(recentHeading);
  const sheets = payload.recentTimesheets || [];
  if (!sheets.length) {
    const emptySheets = document.createElement("p");
    emptySheets.className = "hint";
    emptySheets.textContent = t("No timesheets yet.");
    drop.append(emptySheets);
    return;
  }
  const list = document.createElement("ul");
  list.className = "quick-sheets";
  for (const sheet of sheets) {
    const item = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = sheet.projectName;
    const when = document.createElement("p");
    when.className = "hint";
    when.textContent = weekLine(sheet);
    const totals = weekTotals(sheet);
    const statusLine = document.createElement("p");
    statusLine.className = "hint";
    statusLine.textContent = sheet.approved ? t("Approved") : t("Waiting for approval");
    item.append(title, when, totals, statusLine);
    list.append(item);
  }
  drop.append(list);
}
