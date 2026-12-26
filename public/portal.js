import { onLanguageChange, locale, t, translateError, weekdayShort } from "./i18n.js";
import { isFriday, isValidISODate } from "./shared/dates.js";
import { formatPunchClock, formatPunchWhen } from "./shared/timezone.js";
import { fillWorkerDrop, setRowOpen, tradeText, workerRow } from "./worker-quick.js";

const TOKEN_KEY = "airmazterz.portal";

const loginView = document.querySelector("#login-view");
const appView = document.querySelector("#app-view");
const loginForm = document.querySelector("#login-form");
const loginUsername = document.querySelector("#login-username");
const loginForeman = document.querySelector("#login-foreman");
const loginPin = document.querySelector("#login-pin");
const loginError = document.querySelector("#login-error");
const loginSubmit = document.querySelector("#login-submit");
const logoutButton = document.querySelector("#logout");
const sessionName = document.querySelector("#session-name");
const signinNote = document.querySelector("#signin-note");
const queue = document.querySelector("#queue");
const queueEmpty = document.querySelector("#queue-empty");
const queueError = document.querySelector("#queue-error");
const onSiteBox = document.querySelector("#on-site");
const siteList = document.querySelector("#site-list");
const changePinCard = document.querySelector("#change-pin-card");
const changePinButton = document.querySelector("#change-pin");
const changePinForm = document.querySelector("#change-pin-form");
const changePinCancel = document.querySelector("#change-pin-cancel");
const changePinError = document.querySelector("#change-pin-error");
const changePinSubmit = document.querySelector("#change-pin-submit");
const pinChangedBanner = document.querySelector("#pin-changed-banner");
const partnerDashboard = document.querySelector("#partner-dashboard");

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  company: null,
  foreman: null,
  pinChanged: false,
  quickCache: new Map(),
};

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

function formatPunchTime(iso, timeZone) {
  return formatPunchWhen(iso, timeZone, locale());
}

function formatClockTime(iso, timeZone) {
  return formatPunchClock(iso, timeZone, locale());
}


function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

async function api(path, { method = "GET", body } = {}) {
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "Request failed.");
    error.displayMessage = translateError(data.error || "Request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function sessionLabel() {
  if (!state.company) return t("Signed in");
  if (state.foreman) {
    return t("Signed in as {name} · {company}", {
      name: state.foreman.name,
      company: state.company.name,
    });
  }
  return state.company.name;
}

function paintSignin() {
  sessionName.textContent = sessionLabel();
  if (!state.company) {
    signinNote.hidden = true;
    signinNote.textContent = "";
    return;
  }
  signinNote.hidden = false;
  signinNote.textContent = state.foreman
    ? t("You are signing as {name}. The time is set by the server.", { name: state.foreman.name })
    : t("You are signing as {company}. Enter the company PIN to approve or flag. The time is set by the server.", {
        company: state.company.name,
      });
}

function showLogin(message) {
  appView.hidden = true;
  loginView.hidden = false;
  loginError.hidden = !message;
  loginError.textContent = message || "";
  loginSubmit.disabled = false;
  loginSubmit.textContent = t("Log in");
  loginPin.value = "";
}

function paintPinChangedBanner() {
  pinChangedBanner.hidden = !state.pinChanged;
  pinChangedBanner.textContent = state.pinChanged ? t("PIN changed.") : "";
}

function resetChangePinForm() {
  changePinForm.reset();
  changePinError.hidden = true;
  changePinError.textContent = "";
  changePinSubmit.disabled = false;
}

function closeChangePin({ restoreFocus = false } = {}) {
  changePinCard.hidden = true;
  changePinButton.setAttribute("aria-expanded", "false");
  resetChangePinForm();
  if (restoreFocus && !appView.hidden) changePinButton.focus();
}

function openChangePin() {
  state.pinChanged = false;
  paintPinChangedBanner();
  resetChangePinForm();
  changePinCard.hidden = false;
  changePinButton.setAttribute("aria-expanded", "true");
  changePinForm.currentPin.focus();
}

function clearPortalChrome() {
  state.pinChanged = false;
  paintPinChangedBanner();
  closeChangePin();
  queueError.hidden = true;
  queueError.textContent = "";
  queue.replaceChildren();
  queueEmpty.hidden = true;
  onSiteBox.replaceChildren();
  siteList.replaceChildren();
  state.quickCache.clear();
}


function renderOnSite(people) {
  onSiteBox.replaceChildren();
  if (!people.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = t("Nobody is on site right now.");
    onSiteBox.append(empty);
    return;
  }
  const list = document.createElement("ul");
  list.className = "on-site-list";
  for (const person of people) {
    const trade = document.createElement("span");
    trade.className = "hint";
    trade.textContent = tradeText(person.trade);
    const status = document.createElement("span");
    status.className = "worker-status on-site";
    status.textContent = t("Clocked in at {when}", { when: formatPunchTime(person.clockInAt, person.timeZone) });
    const copy = document.createElement("span");
    copy.className = "worker-copy";
    copy.append(trade, status);
    list.append(workerRow(person, null, copy));
  }
  onSiteBox.append(list);
}

function renderSite(site) {
  const card = document.createElement("section");
  card.className = "card site-card";
  card.dataset.siteId = site.id;
  const title = document.createElement("h2");
  title.textContent = site.name;
  const address = document.createElement("p");
  address.className = "site-meta";
  address.textContent = site.address
    ? `${t("Site address")}: ${site.address}`
    : t("Awaiting clock-in GPS");
  card.append(title, address);
  if (!site.trades?.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = t("No workers assigned yet.");
    card.append(empty);
    return card;
  }
  for (const group of site.trades) {
    const wrap = document.createElement("div");
    wrap.className = "trade-group";
    const heading = document.createElement("h3");
    heading.textContent = tradeText(group.trade);
    const list = document.createElement("ul");
    list.className = "trade-workers";
    for (const worker of group.workers || []) {
      const status = document.createElement("span");
      status.className = worker.onSite ? "worker-status on-site" : "worker-status";
      status.textContent = worker.onSite
        ? t("Clocked in at {when}", { when: formatPunchTime(worker.clockInAt, worker.timeZone) })
        : t("Assigned");
      list.append(workerRow(worker, status));
    }
    wrap.append(heading, list);
    card.append(wrap);
  }
  return card;
}

function collapseOpenRows() {
  for (const row of partnerDashboard.querySelectorAll(".worker-row.open")) setRowOpen(row, false);
}

async function toggleWorkerRow(row) {
  if (row.classList.contains("open")) {
    setRowOpen(row, false);
    return;
  }
  const drop = row.querySelector(".worker-drop");
  const workerId = row.dataset.workerId;
  setRowOpen(row, true);
  if (drop.dataset.loaded === "1") return;
  drop.replaceChildren();
  const loading = document.createElement("p");
  loading.className = "hint";
  loading.textContent = t("Loading…");
  drop.append(loading);
  try {
    let payload = state.quickCache.get(workerId);
    if (!payload) {
      payload = await api(`/api/portal/workers/${encodeURIComponent(workerId)}`);
      state.quickCache.set(workerId, payload);
    }
    if (!row.classList.contains("open")) return;
    fillWorkerDrop(drop, payload);
    drop.dataset.loaded = "1";
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      endPortalSession("");
      return;
    }
    drop.replaceChildren();
    const failed = document.createElement("p");
    failed.className = "form-error";
    failed.textContent = error.displayMessage || translateError(error.message || "Could not load that worker.");
    drop.append(failed);
  }
}

function renderDashboard(payload) {
  state.quickCache.clear();
  renderOnSite(payload.onSite || []);
  siteList.replaceChildren();
  for (const site of payload.sites || []) siteList.append(renderSite(site));
}

function endPortalSession(message) {
  state.token = "";
  state.company = null;
  state.foreman = null;
  sessionStorage.removeItem(TOKEN_KEY);
  clearPortalChrome();
  loginForm.reset();
  showLogin(message);
}

function formatFlagDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale(), {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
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

function priorFlagLine(flag) {
  const line = document.createElement("p");
  line.className = "prior-flag";
  line.textContent = t('Flagged before on {date} by {foreman}: "{note}"', {
    date: formatFlagDate(flag.flaggedAt),
    foreman: flag.foremanName,
    note: flag.note,
  });
  return line;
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

function dayList(days) {
  const list = document.createElement("ul");
  list.className = "days";
  for (const day of days || []) {
    const item = document.createElement("li");
    item.className = "day";
    const label = document.createElement("span");
    label.className = "day-label";
    label.textContent = weekdayShort(day.day);
    const hours = document.createElement("span");
    hours.className = "day-hours";
    hours.textContent = formatHours(day.hours);
    item.append(label, hours);
    list.append(item);
  }
  return list;
}

function renderSheet(sheet) {
  const card = document.createElement("section");
  card.className = "card";
  card.dataset.sheetId = sheet.id;
  const title = document.createElement("h2");
  title.textContent = sheet.workerName;
  const project = document.createElement("p");
  project.textContent = sheet.projectName;
  const foreman = document.createElement("p");
  foreman.textContent = t("Foreman: {name}", { name: sheet.foreman });
  const week = document.createElement("p");
  week.className = "hint";
  week.textContent = weekLine(sheet);
  card.append(title, project, foreman, week, dayList(sheet.days), weekTotals(sheet));
  for (const flag of sheet.priorFlags || []) card.append(priorFlagLine(flag));
  for (const edit of sheet.hourEdits || []) {
    const line = document.createElement("p");
    line.textContent = t("Hours were changed: {reason}", { reason: edit.reason });
    card.append(line);
  }
  const pinLabel = document.createElement("label");
  pinLabel.textContent = state.foreman ? t("Foreman PIN") : t("Company PIN");
  const pin = document.createElement("input");
  pin.type = "password";
  pin.inputMode = "numeric";
  pin.maxLength = 8;
  pin.autocomplete = "current-password";
  pin.className = "sheet-pin";
  pin.placeholder = state.foreman ? t("Enter your foreman PIN") : t("Enter the company PIN");
  pin.setAttribute("aria-label", pin.placeholder);
  const noteLabel = document.createElement("label");
  noteLabel.textContent = t("Note");
  const note = document.createElement("textarea");
  note.className = "sheet-note";
  note.maxLength = 500;
  note.placeholder = t("Required to flag a problem");
  const error = document.createElement("p");
  error.className = "form-error";
  error.hidden = true;
  const row = document.createElement("div");
  row.className = "button-row";
  const approve = document.createElement("button");
  approve.type = "button";
  approve.className = "primary-dark";
  approve.textContent = t("Approve");
  approve.dataset.approve = sheet.id;
  const flag = document.createElement("button");
  flag.type = "button";
  flag.className = "ghost";
  flag.textContent = t("Flag a problem");
  flag.dataset.flag = sheet.id;
  row.append(approve, flag);
  card.append(pinLabel, pin, noteLabel, note, error, row);
  return card;
}

function finishCard(card, text) {
  card.replaceChildren();
  const done = document.createElement("p");
  done.textContent = text;
  card.append(done);
}

async function loadQueue() {
  queueError.hidden = true;
  const [dashboard, payload] = await Promise.all([
    api("/api/portal/dashboard"),
    api("/api/portal/timesheets"),
  ]);
  state.company = payload.company;
  state.foreman = payload.foreman || null;
  paintSignin();
  renderDashboard(dashboard);
  queue.replaceChildren();
  const sheets = payload.timesheets || [];
  queueEmpty.hidden = sheets.length > 0;
  for (const sheet of sheets) queue.append(renderSheet(sheet));
  loginView.hidden = true;
  appView.hidden = false;
  paintPinChangedBanner();
}

async function onLogin(event) {
  event.preventDefault();
  loginError.hidden = true;
  loginSubmit.disabled = true;
  loginSubmit.textContent = t("Logging in…");
  try {
    const foreman = loginForeman.value.trim();
    const data = await api("/api/portal/login", {
      method: "POST",
      body: foreman
        ? { username: loginUsername.value.trim(), foreman, pin: loginPin.value }
        : { username: loginUsername.value.trim(), pin: loginPin.value },
    });
    state.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, data.token);
    clearPortalChrome();
    loginPin.value = "";
    await loadQueue();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = error.displayMessage || translateError(error.message || "Login failed.");
    loginSubmit.disabled = false;
    loginSubmit.textContent = t("Log in");
  }
}

async function onLogout() {
  const token = state.token;
  endPortalSession("");
  if (!token) return;
  try {
    await fetch("/api/portal/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  } catch {
    // The local session is already gone.
  }
}

async function onQueueClick(event) {
  const button = event.target.closest("button");
  if (!button) return;
  const card = button.closest("[data-sheet-id]");
  if (!card) return;
  const pin = card.querySelector(".sheet-pin")?.value || "";
  const error = card.querySelector(".form-error");
  const approveId = button.dataset.approve;
  const flagId = button.dataset.flag;
  if (!approveId && !flagId) return;
  if (error) {
    error.hidden = true;
    error.textContent = "";
  }
  button.disabled = true;
  try {
    if (approveId) {
      const result = await api(`/api/portal/timesheets/${approveId}/approve`, {
        method: "POST",
        body: { pin },
      });
      finishCard(card, t("Approved by {name} on {when}.", {
        name: result.foremanName,
        when: formatWhen(result.approvedAt),
      }));
      return;
    }
    const note = card.querySelector(".sheet-note").value;
    const result = await api(`/api/portal/timesheets/${flagId}/flag`, {
      method: "POST",
      body: { pin, note },
    });
    finishCard(card, t("Flagged for {worker}. The office will review it.", { worker: result.workerName }));
  } catch (caught) {
    if (error) {
      error.hidden = false;
      error.textContent = caught.displayMessage || translateError(caught.message || "Could not save that.");
    }
    button.disabled = false;
  }
}

changePinButton.addEventListener("click", () => {
  if (changePinCard.hidden) openChangePin();
  else closeChangePin({ restoreFocus: true });
});

changePinCancel.addEventListener("click", () => {
  closeChangePin({ restoreFocus: true });
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || appView.hidden) return;
  if (partnerDashboard.querySelector(".worker-row.open")) {
    event.preventDefault();
    collapseOpenRows();
    return;
  }
  if (changePinCard.hidden) return;
  event.preventDefault();
  closeChangePin({ restoreFocus: true });
});

changePinForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  changePinError.hidden = true;
  changePinSubmit.disabled = true;
  try {
    await api("/api/portal/pin", {
      method: "POST",
      body: {
        currentPin: changePinForm.currentPin.value,
        newPin: changePinForm.newPin.value,
        repeatPin: changePinForm.repeatPin.value,
      },
    });
    state.pinChanged = true;
    closeChangePin();
    paintPinChangedBanner();
    try {
      await loadQueue();
    } catch (loadError) {
      queueError.hidden = false;
      queueError.textContent = loadError.displayMessage || translateError(loadError.message || "Could not save that.");
    }
    pinChangedBanner.focus();
    window.scrollTo(0, 0);
  } catch (error) {
    if (error.status === 401 || error.status === 403) {
      endPortalSession("");
      return;
    }
    changePinError.hidden = false;
    changePinError.textContent = error.displayMessage || translateError(error.message || "Could not change the PIN.");
  } finally {
    changePinSubmit.disabled = false;
  }
});

partnerDashboard.addEventListener("click", (event) => {
  const control = event.target.closest("[data-worker-toggle]");
  if (!control) return;
  const row = control.closest(".worker-row");
  if (!row) return;
  toggleWorkerRow(row);
});

loginForm.addEventListener("submit", onLogin);
logoutButton.addEventListener("click", onLogout);
queue.addEventListener("click", onQueueClick);

if (state.token) {
  loadQueue().catch((error) => {
    endPortalSession(error.status === 401 || error.status === 403 ? "" : (error.displayMessage || translateError(error.message)));
  });
}

onLanguageChange(() => {
  if (!loginView.hidden) {
    loginSubmit.textContent = loginSubmit.disabled ? t("Logging in…") : t("Log in");
  }
  if (state.company && !appView.hidden) {
    paintSignin();
    paintPinChangedBanner();
    loadQueue().catch((error) => {
      queueError.hidden = false;
      queueError.textContent = error.displayMessage || translateError(error.message || "Could not save that.");
    });
  }
});
