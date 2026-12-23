import { chicagoWallToIso, renderAdminBoard } from "./admin.js";
import { onLanguageChange, locale, t, translateError, weekdayShort } from "./i18n.js";
import { captureLocation, GPS_OPTIONS } from "./location.js";
import { enrollPasskey, paintPasskeyCard, rememberPasskeyId, savedPasskeyId, showPasskeyLogin, signInWithPasskey } from "./passkey.js";
import { snapToSunday, isValidISODate } from "./shared/dates.js";
import { formatPunchClock, formatPunchWhen, zoneLabel } from "./shared/timezone.js";
import { isOfficeAdmin } from "./shared/roles.js";

const TOKEN_KEY = "airmazterz.session";
const PORTAL_TOKEN_KEY = "airmazterz.portal";
const OLD_CLOCK_KEY = "airmazterz-timesheet-clock";
const ENTRY_TABS = ["existing", "new", "company", "admin"];

const loginView = document.querySelector("#login-view");
const appView = document.querySelector("#app-view");
const adminView = document.querySelector("#admin-view");
const adminSession = document.querySelector("#admin-session");
const adminWeekInput = document.querySelector("#admin-week");
const adminWeekHelp = document.querySelector("#admin-week-help");
const adminRows = document.querySelector("#admin-rows");
const adminEmpty = document.querySelector("#admin-empty");
const adminError = document.querySelector("#admin-error");
const adminLogoutButton = document.querySelector("#admin-logout");
const loginForm = document.querySelector("#login-form");
const loginUsername = document.querySelector("#login-username");
const loginPin = document.querySelector("#login-pin");
const loginError = document.querySelector("#login-error");
const loginSubmit = document.querySelector("#login-submit");
const logoutButton = document.querySelector("#logout");
const sessionName = document.querySelector("#session-name");
const weekHelp = document.querySelector("#week-help");
const projectName = document.querySelector("#project-name");
const noProject = document.querySelector("#no-project");
const foremanName = document.querySelector("#foreman-name");
const noForeman = document.querySelector("#no-foreman");
const liveClock = document.querySelector("#live-clock");
const liveDate = document.querySelector("#live-date");
const clockStatus = document.querySelector("#clock-status");
const openNote = document.querySelector("#open-note");
const locationStatus = document.querySelector("#location-status");
const clockInButton = document.querySelector("#clock-in");
const clockOutButton = document.querySelector("#clock-out");
const retryGpsButton = document.querySelector("#retry-gps");
const punchLog = document.querySelector("#punch-log");
const dayList = document.querySelector("#day-list");
const hourMetrics = document.querySelector("#hour-metrics");
const regularTotal = document.querySelector("#regular-total");
const overtimeTotal = document.querySelector("#overtime-total");
const grandTotal = document.querySelector("#grand-total");
const overtimeCard = overtimeTotal.closest("div");
const timesheetForm = document.querySelector("#timesheet-form");
const submitButton = document.querySelector("#submit-timesheet");
const approvalStatus = document.querySelector("#approval-status");
const banner = document.querySelector("#form-banner");
const documentForm = document.querySelector("#document-form");
const documentType = document.querySelector("#document-type");
const documentFile = document.querySelector("#document-file");
const documentSubmit = document.querySelector("#document-submit");
const documentStatus = document.querySelector("#document-status");
const documentError = document.querySelector("#document-error");
const documentList = document.querySelector("#document-list");

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  me: null,
  week: null,
  busy: false,
  holdBanner: false,
};

let cachedFix = null;
let clockTimer = null;
let weekGeneration = 0;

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

function siteZone() {
  return state.week?.timeZone || "America/Chicago";
}

function formatPunchTime(iso, timeZone = siteZone()) {
  return formatPunchWhen(iso, timeZone, locale());
}

function formatClockTime(iso, timeZone = siteZone()) {
  return formatPunchClock(iso, timeZone, locale());
}

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function formatFix(location) {
  if (!location || location.latitude == null || location.longitude == null) return "";
  const accuracy =
    location.accuracy == null || !Number.isFinite(Number(location.accuracy))
      ? ""
      : `, ±${Math.round(Number(location.accuracy))} m`;
  return `${Number(location.latitude).toFixed(5)}, ${Number(location.longitude).toFixed(5)}${accuracy}`;
}

function clearLocalPunchData() {
  cachedFix = null;
  state.token = "";
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(OLD_CLOCK_KEY);
}

function showEntryTab(name) {
  const selected = ENTRY_TABS.includes(name) ? name : "existing";
  for (const tab of ENTRY_TABS) {
    const button = document.querySelector(`#tab-${tab}`);
    const panel = document.querySelector(`#panel-${tab}`);
    const on = tab === selected;
    if (button) button.setAttribute("aria-selected", on ? "true" : "false");
    if (panel) panel.hidden = !on;
  }
}

function showLogin(message) {
  stopClock();
  state.me = null;
  state.week = null;
  appView.hidden = true;
  adminView.hidden = true;
  loginView.hidden = false;
  loginError.hidden = !message;
  loginError.textContent = message || "";
  loginSubmit.disabled = false;
  loginSubmit.textContent = t("Log in");
}

function showApp() {
  loginView.hidden = true;
  if (isOfficeAdmin(state.me.role)) {
    appView.hidden = true;
    adminView.hidden = false;
    adminSession.textContent = t("Signed in as {name}", { name: state.me.name });
    return;
  }
  adminView.hidden = true;
  appView.hidden = false;
  sessionName.textContent = t("Signed in as {name}", { name: state.me.name });
  startClock();
}

function setLocationText(text, kind) {
  locationStatus.textContent = text;
  locationStatus.classList.remove("good", "warn");
  if (kind) locationStatus.classList.add(kind);
}

function setBanner(type, title, text) {
  banner.hidden = false;
  banner.className = `banner ${type}`;
  banner.replaceChildren();
  const heading = document.createElement("strong");
  heading.textContent = title;
  const copy = document.createElement("p");
  copy.textContent = text;
  banner.append(heading, copy);
  if (type === "failure" || type === "success") banner.setAttribute("role", "alert");
  else banner.setAttribute("role", "status");
}

function clearBanner() {
  banner.hidden = true;
  banner.className = "banner";
  banner.replaceChildren();
  banner.removeAttribute("role");
}

async function api(path, { method = "GET", body } = {}) {
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    const error = new Error("Could not reach the server.");
    error.status = 0;
    throw error;
  }
  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (response.status === 401) {
    clearLocalPunchData();
    showLogin(translateError(data?.error || "Login required."));
    const error = new Error(data?.error || "Login required.");
    error.status = 401;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data?.error || "Request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function requestPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject({ code: 2 });
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, GPS_OPTIONS);
  });
}

function readLocation() {
  return captureLocation({
    getPosition: requestPosition,
    getCache: () => cachedFix,
    setCache(fix) {
      cachedFix = fix;
    },
    onAttempt(attempt) {
      locationState = { kind: "attempt", attempt };
      paintLocation();
    },
  });
}

let locationState = { kind: "hint" };

function describeLocation(location) {
  if (location.status === "captured") {
    const fix = formatFix(location);
    const text = location.reused ? t("Using a recent fix: {fix}", { fix }) : t("GPS ready: {fix}", { fix });
    return { text, kind: "good" };
  }
  return { text: t("No location: {reason}", { reason: translateError(location.reason) }), kind: "warn" };
}

function locationSavedPhrase(location) {
  if (location.status === "captured") return t("Location saved ({fix}).", { fix: formatFix(location) });
  return t("Saved with no location: {reason}", { reason: translateError(location.reason) });
}

function paintLocation() {
  if (locationState.kind === "attempt") {
    setLocationText(t("Getting a GPS fix… (try {attempt} of 2)", { attempt: locationState.attempt }), "warn");
    return;
  }
  if (locationState.kind === "saved") {
    const saved = locationSavedPhrase(locationState.location);
    const text = locationState.action === "in" ? t("Clocked in. {saved}", { saved }) : t("Clocked out. {saved}", { saved });
    setLocationText(text, locationState.tone);
    return;
  }
  if (locationState.kind === "described") {
    const described = describeLocation(locationState.location);
    setLocationText(described.text, described.kind);
    return;
  }
  setLocationText(t("Clock in needs GPS. Clock out still saves if GPS fails."));
}

function mapLink(latitude, longitude) {
  const link = document.createElement("a");
  const url = new URL("https://www.google.com/maps");
  url.searchParams.set("q", `${latitude},${longitude}`);
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = t("Map");
  return link;
}

function locationLine(label, location) {
  const line = document.createElement("p");
  line.className = "loc-line";
  const placeLabel = t(label);
  if (location && location.status === "captured" && location.latitude != null && location.longitude != null) {
    line.append(`${placeLabel}: ${formatFix(location)} `);
    line.append(mapLink(location.latitude, location.longitude));
    return line;
  }
  const reason = location?.reason ? ` (${translateError(location.reason)})` : "";
  line.textContent = t("{label}: No location{reason}", { label: placeLabel, reason });
  return line;
}

function renderPunches(punches) {
  punchLog.replaceChildren();
  if (!punches || punches.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = t("No punches for this week.");
    punchLog.append(empty);
    return;
  }
  for (const punch of punches) {
    const item = document.createElement("li");
    item.className = "punch";
    const when = document.createElement("p");
    when.className = "punch-when";
    const zone = punch.timeZone || siteZone();
    const end = punch.clockOutAt ? formatClockTime(punch.clockOutAt, zone) : t("still in");
    when.textContent = `${formatPunchTime(punch.clockInAt, zone)} – ${end}`;
    const hours = document.createElement("p");
    hours.className = "punch-hours";
    hours.textContent = `${t("{hours} h", { hours: formatHours(punch.hours) })} · ${punch.projectName}`;
    item.append(when, hours, locationLine("In", punch.clockInLocation));
    if (punch.clockInAddress) {
      const site = document.createElement("p");
      site.className = "loc-line";
      site.textContent = t("Work site: {address}", { address: punch.clockInAddress });
      item.append(site);
    }
    if (punch.clockOutAt) item.append(locationLine("Out", punch.clockOutLocation));
    punchLog.append(item);
  }
}

function renderDays(days) {
  dayList.replaceChildren();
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
    dayList.append(item);
  }
}

function updateButtons() {
  const open = Boolean(state.week?.openPunch);
  const hasProject = Boolean(state.week?.projectId);
  const hasForeman = Boolean(state.week?.foreman);
  clockInButton.disabled = state.busy || open || !hasProject;
  clockOutButton.disabled = state.busy || !open;
  retryGpsButton.disabled = state.busy;
  submitButton.disabled = state.busy || Boolean(state.week?.submission) || !hasProject || !hasForeman;
}

function showAssignment(nameEl, emptyEl, value) {
  const text = typeof value === "string" ? value.trim() : "";
  nameEl.hidden = !text;
  nameEl.textContent = text;
  emptyEl.hidden = Boolean(text);
}

function applyWeek(week) {
  state.week = week;
  weekHelp.textContent = t("Monday {start} through Sunday {end}.", {
    start: formatCalendar(week.weekStart),
    end: formatCalendar(week.weekEnding),
  });
  showAssignment(projectName, noProject, week.projectName);
  showAssignment(foremanName, noForeman, week.foreman);
  if (week.submission?.approvedAt) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = t("Approved by {name} on {when}.", {
      name: week.submission.approvedBy,
      when: formatWhen(week.submission.approvedAt),
    });
  } else if (week.submission) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = t("Waiting for approval");
  } else if (week.reset) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = t("The office changed your hours. You'll need to sign again.");
  } else if (week.flag) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = t("Your foreman flagged this week. The office will review it; you'll need to sign again.");
  } else {
    approvalStatus.hidden = true;
    approvalStatus.textContent = "";
  }
  dayList.hidden = false;
  hourMetrics.hidden = false;
  renderDays(week.days);
  regularTotal.textContent = formatHours(week.regular);
  overtimeTotal.textContent = formatHours(week.overtime);
  grandTotal.textContent = formatHours(week.total);
  overtimeCard.classList.toggle("hot", Number(week.overtime) > 0);
  renderPunches(week.punches);
  if (!week.openPunch) {
    clockStatus.textContent = t("You are clocked out.");
    openNote.hidden = true;
    openNote.textContent = "";
  } else {
    clockStatus.textContent = t("Clocked in since {when} on {project}.", {
      when: formatPunchTime(week.openPunch.clockInAt, week.openPunch.timeZone || week.timeZone),
      project: week.openPunch.projectName,
    });
    openNote.hidden = false;
    const hoursNote = week.openPunch.inThisWeek
      ? t("These hours are added to the week when you clock out.")
      : t("This open punch started before this week. Clock out still saves it.");
    openNote.textContent = week.openPunch.clockInAddress
      ? `${hoursNote} ${t("Work site: {address}", { address: week.openPunch.clockInAddress })}`
      : hoursNote;
  }
  updateButtons();
  if (state.holdBanner) return;
  if (week.submission) {
    setBanner(
      "info",
      t("Timesheet already submitted"),
      t("Submission ID {id}. Regular {regular}, overtime {overtime}, total {total}.", {
        id: week.submission.id,
        regular: formatHours(week.submission.regular),
        overtime: formatHours(week.submission.overtime),
        total: formatHours(week.submission.total),
      }),
    );
  } else {
    clearBanner();
  }
}

async function refreshWeek() {
  const generation = ++weekGeneration;
  const week = await api("/api/week");
  if (generation !== weekGeneration) return;
  applyWeek(week);
}

function tick() {
  const now = new Date();
  const zone = siteZone();
  liveClock.textContent = new Intl.DateTimeFormat(locale(), {
    timeZone: zone,
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(now);
  liveDate.textContent = `${new Intl.DateTimeFormat(locale(), {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now)} ${zoneLabel(zone)}`;
}

function startClock() {
  stopClock();
  tick();
  clockTimer = setInterval(tick, 1000);
}

function stopClock() {
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = null;
}

async function loadAdminWeek() {
  adminError.hidden = true;
  const params = new URLSearchParams();
  if (adminWeekInput.value && isValidISODate(adminWeekInput.value)) params.set("weekEnding", adminWeekInput.value);
  const query = params.toString();
  const payload = await api(query ? `/api/admin/week?${query}` : "/api/admin/week");
  if (adminWeekInput.value !== payload.weekEnding) adminWeekInput.value = payload.weekEnding;
  adminWeekHelp.textContent = t("Monday {start} through Sunday {end}.", {
    start: formatCalendar(payload.weekStart),
    end: formatCalendar(payload.weekEnding),
  });
  renderAdminBoard(adminRows, adminEmpty, payload, {
    async approve(id, password) {
      await api(`/api/admin/timesheets/${id}/approve`, { method: "POST", body: { password } });
      await loadAdminWeek();
    },
    async correct(id, body) {
      await api(`/api/admin/punches/${id}/correct`, { method: "POST", body });
      await loadAdminWeek();
    },
  });
}

adminRows.addEventListener("click", (event) => {
  const approve = event.target.closest("[data-approve-sheet]");
  const correct = event.target.closest("[data-correct-punch]");
  const confirmFix = event.target.closest("[data-confirm-punch]");
  if (!approve && !correct && !confirmFix) return;
  if (correct) {
    const punch = correct.closest(".punch");
    const reason = punch.querySelector(".correct-reason").value.trim();
    if (!reason) {
      adminError.hidden = false;
      adminError.textContent = t("Enter a reason before fixing the hours.");
      return;
    }
    adminError.hidden = true;
    correct.dataset.confirmPunch = correct.dataset.correctPunch;
    delete correct.dataset.correctPunch;
    correct.textContent = t("Confirm");
    return;
  }
  const run = approve
    ? api(`/api/admin/timesheets/${approve.dataset.approveSheet}/approve`, {
        method: "POST",
        body: { password: approve.parentElement.querySelector(".approve-password")?.value || "" },
      })
    : api(`/api/admin/punches/${confirmFix.dataset.confirmPunch}/correct`, {
        method: "POST",
        body: {
          clockInAt: chicagoWallToIso(
            confirmFix.closest(".punch").querySelector(".correct-in").value,
            confirmFix.closest(".punch").querySelector(".correct-in").dataset.timeZone,
          ),
          clockOutAt: chicagoWallToIso(
            confirmFix.closest(".punch").querySelector(".correct-out").value,
            confirmFix.closest(".punch").querySelector(".correct-out").dataset.timeZone,
          ),
          reason: confirmFix.closest(".punch").querySelector(".correct-reason").value.trim(),
        },
      });
  run
    .then(() => loadAdminWeek())
    .catch((error) => {
      if (error.status !== 401) {
        adminError.hidden = false;
        adminError.textContent = translateError(error.message);
      }
    });
});

async function onAdminWeekChange() {
  if (adminWeekInput.value && isValidISODate(adminWeekInput.value)) {
    const snapped = snapToSunday(adminWeekInput.value);
    if (snapped && snapped !== adminWeekInput.value) adminWeekInput.value = snapped;
  }
  try {
    await loadAdminWeek();
  } catch (error) {
    if (error.status === 401) return;
    adminError.hidden = false;
    adminError.textContent = translateError(error.message);
  }
}

async function refreshPasskeyCards() {
  let ready = false;
  if (state.token) {
    try {
      const data = await api("/api/passkeys");
      ready = (data.devices || []).some((device) => device.id === savedPasskeyId());
      if (!ready) rememberPasskeyId("");
    } catch (error) {
      if (error.status === 401) throw error;
    }
  }
  for (const card of document.querySelectorAll("[data-passkey-card]")) {
    paintPasskeyCard(card, { ready });
  }
}

async function onEnroll(card) {
  const button = card.querySelector(".passkey-enroll");
  if (!button || button.disabled) return;
  paintPasskeyCard(card, { ready: false, busy: true });
  try {
    const result = await enrollPasskey((path, options) => api(path, options));
    rememberPasskeyId(result.device?.id || "");
    await refreshPasskeyCards();
  } catch (error) {
    if (error.status === 401) return;
    paintPasskeyCard(card, { ready: false });
    card.querySelector(".passkey-status").textContent = translateError(
      error.message || "Could not turn on fingerprint or face login.",
    );
  }
}

async function loadWorkspace() {
  const me = await api("/api/me");
  state.me = me;
  showApp();
  await refreshPasskeyCards();
  if (isOfficeAdmin(me.role)) {
    const requested = new URLSearchParams(location.search).get("weekEnding");
    if (requested && isValidISODate(requested)) {
      const snapped = snapToSunday(requested);
      if (snapped) adminWeekInput.value = snapped;
    }
    await loadAdminWeek();
    return;
  }
  await refreshWeek();
  try {
    await loadDocuments();
  } catch (error) {
    if (error.status === 401) throw error;
    documentError.hidden = false;
    documentError.textContent = error.message;
  }
}

async function onLogin(event) {
  event.preventDefault();
  loginError.hidden = true;
  loginSubmit.disabled = true;
  loginSubmit.textContent = t("Logging in…");
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: loginUsername.value.trim(),
        pin: loginPin.value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (data.pending) {
        const checking = !document.querySelector("#pending-panel").hidden;
        showPending(checking ? "Still waiting. The office has not approved the login yet." : data.error);
        loginSubmit.disabled = false;
        loginSubmit.textContent = t("Log in");
        return;
      }
      if (!document.querySelector("#pending-panel").hidden) hidePending();
      loginError.hidden = false;
      loginError.textContent = translateError(data.error || "Login failed.");
      loginSubmit.disabled = false;
      loginSubmit.textContent = t("Log in");
      return;
    }
    clearLocalPunchData();
    state.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, data.token);
    loginPin.value = "";
    await loadWorkspace();
  } catch (error) {
    const text = error instanceof TypeError
      ? t("We could not reach the office. Check your connection and try again.")
      : translateError(error.message || "Login failed.");
    const pending = document.querySelector("#pending-panel");
    if (pending && !pending.hidden) {
      const node = document.querySelector("#pending-error");
      node.hidden = false;
      node.textContent = text;
    } else {
      loginError.hidden = false;
      loginError.textContent = text;
    }
    loginSubmit.disabled = false;
    loginSubmit.textContent = t("Log in");
  }
}

function showPending(message) {
  document.querySelector("#login-form").hidden = true;
  document.querySelector("#pending-panel").hidden = false;
  const status = document.querySelector("#pending-status");
  status.textContent = message ? translateError(message) : t("The office checks the last 4 of your Social Security number and then turns on this login. Until then you cannot clock in.");
  document.querySelector("#pending-error").hidden = true;
}

function hidePending() {
  document.querySelector("#pending-panel").hidden = true;
  document.querySelector("#login-form").hidden = false;
}

async function onPasskeyLogin() {
  const button = document.querySelector("#passkey-login");
  loginError.hidden = true;
  button.disabled = true;
  button.textContent = t("Checking fingerprint…");
  try {
    const data = await signInWithPasskey();
    clearLocalPunchData();
    state.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, data.token);
    loginPin.value = "";
    await loadWorkspace();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = translateError(error.message || "Fingerprint or face login failed. Use your name and PIN or password.");
  } finally {
    button.disabled = false;
    button.textContent = t("Sign in with fingerprint or face");
  }
}

async function onLogout() {
  const token = state.token;
  clearLocalPunchData();
  showLogin("");
  if (!token) return;
  try {
    await fetch("/api/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // The local session and GPS cache are already gone.
  }
}

async function onClock(action) {
  if (state.busy) return;
  if (action === "in" && !state.week?.projectId) {
    setBanner("failure", t("Clock in failed"), t("No project assigned yet. Contact the office."));
    return;
  }
  state.busy = true;
  updateButtons();
  try {
    const location = await readLocation();
    locationState = { kind: "described", location };
    paintLocation();
    if (action === "in" && location.status !== "captured") {
      setBanner("failure", t("Clock in failed"), t("Clock in needs a GPS location."));
      return;
    }
    const described = describeLocation(location);
    const result = await api("/api/clock", {
      method: "POST",
      body: { action, location },
    });
    if (result.week) {
      weekGeneration += 1;
      applyWeek(result.week);
    } else {
      await refreshWeek();
    }
    locationState = { kind: "saved", action, location, tone: described.kind };
    paintLocation();
  } catch (error) {
    if (error.status !== 401) {
      setBanner("failure", action === "in" ? t("Clock in failed") : t("Clock out failed"), translateError(error.message));
    }
  } finally {
    state.busy = false;
    updateButtons();
  }
}

async function onRetryGps() {
  if (state.busy) return;
  state.busy = true;
  updateButtons();
  try {
    const location = await readLocation();
    locationState = { kind: "described", location };
    paintLocation();
  } finally {
    state.busy = false;
    updateButtons();
  }
}

function validateTimesheet() {
  if (!state.week?.projectId) return t("No project assigned yet. Contact the office.");
  if (!state.week?.foreman) return t("No foreman assigned yet. Contact the office.");
  if (!state.week || Number(state.week.total) <= 0) {
    return t("This week has no hours for that project. Clock in and out before submitting.");
  }
  return "";
}

async function onSubmit(event) {
  event.preventDefault();
  const problem = validateTimesheet();
  if (problem) {
    setBanner("failure", t("Timesheet was not submitted"), problem);
    return;
  }
  state.busy = true;
  updateButtons();
  try {
    const result = await api("/api/timesheets", {
      method: "POST",
      body: {},
    });
    state.holdBanner = true;
    setBanner(
      "success",
      t("Timesheet submitted"),
      t("Submission ID {id}. Regular {regular}, overtime {overtime}, total {total}.", {
        id: result.id,
        regular: formatHours(result.regular),
        overtime: formatHours(result.overtime),
        total: formatHours(result.total),
      }),
    );
    try {
      await refreshWeek();
    } catch (refreshError) {
      if (refreshError.status === 401) throw refreshError;
      if (state.week) {
        state.week.submission = {
          id: result.id,
          regular: result.regular,
          overtime: result.overtime,
          total: result.total,
        };
      }
    } finally {
      state.holdBanner = false;
    }
  } catch (error) {
    if (error.status !== 401) {
      setBanner("failure", t("Timesheet was not submitted"), translateError(error.message));
    }
  } finally {
    state.busy = false;
    updateButtons();
  }
}

function filenameFromDisposition(header, fallback) {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header || "");
  if (star) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      return fallback || "document";
    }
  }
  const plain = /filename="([^"]*)"/i.exec(header || "");
  return (plain && plain[1]) || fallback || "document";
}

function renderDocuments(documents) {
  documentList.replaceChildren();
  if (!documents.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No documents yet.";
    documentList.append(empty);
    return;
  }
  for (const doc of documents) {
    const item = document.createElement("li");
    item.dataset.documentId = doc.id;
    const title = document.createElement("p");
    title.className = "punch-when";
    title.textContent = doc.typeLabel;
    const meta = document.createElement("p");
    meta.className = "punch-hours";
    meta.textContent = `${doc.filename} · ${doc.centralTime}`;
    const actions = document.createElement("div");
    actions.className = "document-actions";
    const view = document.createElement("button");
    view.type = "button";
    view.className = "ghost";
    view.textContent = "View";
    view.dataset.viewDocument = doc.id;
    view.dataset.filename = doc.filename;
    const download = document.createElement("button");
    download.type = "button";
    download.className = "ghost";
    download.textContent = "Download";
    download.dataset.downloadDocument = doc.id;
    download.dataset.filename = doc.filename;
    actions.append(view, download);
    item.append(title, meta, actions);
    documentList.append(item);
  }
}

async function loadDocuments() {
  const payload = await api("/api/documents");
  renderDocuments(payload.documents || []);
}

async function fetchOwnDocument(id, fallbackName) {
  const response = await fetch(`/api/documents/${id}`, {
    headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
  });
  const type = response.headers.get("content-type") || "";
  if (response.status === 401) {
    clearLocalPunchData();
    showLogin("Login required.");
    const error = new Error("Login required.");
    error.status = 401;
    throw error;
  }
  if (!response.ok) {
    const data = type.includes("json") ? await response.json().catch(() => ({})) : {};
    const error = new Error(data.error || "Could not open that file.");
    error.status = response.status;
    throw error;
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get("Content-Disposition"), fallbackName),
  };
}

function saveBlob(file) {
  const url = URL.createObjectURL(file.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function onDocumentSubmit(event) {
  event.preventDefault();
  documentError.hidden = true;
  documentStatus.hidden = true;
  const file = documentFile.files && documentFile.files[0];
  if (!file) {
    documentError.hidden = false;
    documentError.textContent = "Choose a file to upload.";
    return;
  }
  documentSubmit.disabled = true;
  try {
    const body = new FormData();
    body.append("documentType", documentType.value);
    body.append("file", file);
    const response = await fetch("/api/documents", {
      method: "POST",
      headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
      body,
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      clearLocalPunchData();
      showLogin(data.error || "Login required.");
      return;
    }
    if (!response.ok) {
      documentError.hidden = false;
      documentError.textContent = data.error || "Could not upload that file.";
      return;
    }
    documentFile.value = "";
    documentStatus.hidden = false;
    documentStatus.textContent = `Added ${data.typeLabel}.`;
    await loadDocuments();
  } catch (error) {
    if (error.status === 401) return;
    documentError.hidden = false;
    documentError.textContent = error.message || "Could not upload that file.";
  } finally {
    documentSubmit.disabled = false;
  }
}

documentForm.addEventListener("submit", onDocumentSubmit);
documentList.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  const id = button.dataset.viewDocument || button.dataset.downloadDocument;
  if (!id) return;
  const opening = Boolean(button.dataset.viewDocument);
  const popup = opening ? window.open("about:blank", "_blank") : null;
  button.disabled = true;
  fetchOwnDocument(id, button.dataset.filename)
    .then((file) => {
      if (opening && popup && !popup.closed) {
        const url = URL.createObjectURL(file.blob);
        popup.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 120000);
        return;
      }
      if (popup && !popup.closed) popup.close();
      saveBlob(file);
    })
    .catch((error) => {
      if (popup && !popup.closed) popup.close();
      if (error.status === 401) return;
      documentError.hidden = false;
      documentError.textContent = error.message;
    })
    .finally(() => {
      button.disabled = false;
    });
});

const companyLoginForm = document.querySelector("#company-login-form");
const companyLoginError = document.querySelector("#company-login-error");
const companyLoginSubmit = document.querySelector("#company-login-submit");
const adminEntryForm = document.querySelector("#admin-entry-form");
const adminEntryError = document.querySelector("#admin-entry-error");
const adminEntrySubmit = document.querySelector("#admin-entry-submit");

document.querySelector("#entry-tabs")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-entry-tab]");
  if (!button) return;
  showEntryTab(button.dataset.entryTab);
});

async function onCompanyLogin(event) {
  event.preventDefault();
  companyLoginError.hidden = true;
  companyLoginSubmit.disabled = true;
  companyLoginSubmit.textContent = t("Logging in…");
  try {
    const username = document.querySelector("#company-login-username").value.trim();
    const foreman = document.querySelector("#company-login-name").value.trim();
    const pin = document.querySelector("#company-login-pin").value;
    const response = await fetch("/api/portal/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(foreman ? { username, foreman, pin } : { username, pin }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      companyLoginError.hidden = false;
      companyLoginError.textContent = translateError(data.error || "Login failed.");
      companyLoginSubmit.disabled = false;
      companyLoginSubmit.textContent = t("Log in");
      return;
    }
    sessionStorage.setItem(PORTAL_TOKEN_KEY, data.token);
    document.querySelector("#company-login-pin").value = "";
    location.replace("/portal");
  } catch (error) {
    companyLoginError.hidden = false;
    companyLoginError.textContent = translateError(error.message || "Login failed.");
    companyLoginSubmit.disabled = false;
    companyLoginSubmit.textContent = t("Log in");
  }
}

async function acceptAdminEntry(data) {
  if (!data?.token || !isOfficeAdmin(data.employee?.role)) {
    adminEntryError.hidden = false;
    adminEntryError.textContent = t("This login is for administrators.");
    adminEntrySubmit.disabled = false;
    adminEntrySubmit.textContent = t("Log in");
    const passkeyButton = document.querySelector("#admin-entry-passkey");
    if (passkeyButton) {
      passkeyButton.disabled = false;
      passkeyButton.textContent = t("Sign in with fingerprint or face");
    }
    if (data?.token) {
      try {
        await fetch("/api/logout", {
          method: "POST",
          headers: { Authorization: `Bearer ${data.token}` },
        });
      } catch {
        // The unused session can expire on its own.
      }
    }
    return;
  }
  sessionStorage.setItem(TOKEN_KEY, data.token);
  const password = document.querySelector("#admin-entry-password");
  if (password) password.value = "";
  location.replace("/admin");
}

async function onAdminEntryLogin(event) {
  event.preventDefault();
  adminEntryError.hidden = true;
  adminEntrySubmit.disabled = true;
  adminEntrySubmit.textContent = t("Logging in…");
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: document.querySelector("#admin-entry-username").value.trim(),
        pin: document.querySelector("#admin-entry-password").value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      adminEntryError.hidden = false;
      adminEntryError.textContent = translateError(data.error || "Login failed.");
      adminEntrySubmit.disabled = false;
      adminEntrySubmit.textContent = t("Log in");
      return;
    }
    await acceptAdminEntry(data);
  } catch (error) {
    adminEntryError.hidden = false;
    adminEntryError.textContent = translateError(error.message || "Login failed.");
    adminEntrySubmit.disabled = false;
    adminEntrySubmit.textContent = t("Log in");
  }
}

async function onAdminEntryPasskey() {
  const button = document.querySelector("#admin-entry-passkey");
  adminEntryError.hidden = true;
  button.disabled = true;
  button.textContent = t("Checking fingerprint…");
  try {
    await acceptAdminEntry(await signInWithPasskey());
  } catch (error) {
    adminEntryError.hidden = false;
    adminEntryError.textContent = translateError(
      error.message || "Fingerprint or face login failed. Use your name and PIN or password.",
    );
    button.disabled = false;
    button.textContent = t("Sign in with fingerprint or face");
  }
}

loginForm.addEventListener("submit", onLogin);
document.querySelector("#pending-check")?.addEventListener("click", () => loginForm.requestSubmit());
document.querySelector("#pending-back")?.addEventListener("click", () => {
  hidePending();
  loginError.hidden = true;
});
document.querySelector("#passkey-login").addEventListener("click", onPasskeyLogin);
companyLoginForm.addEventListener("submit", onCompanyLogin);
adminEntryForm.addEventListener("submit", onAdminEntryLogin);
document.querySelector("#admin-entry-passkey").addEventListener("click", onAdminEntryPasskey);
showPasskeyLogin(document.querySelector("#admin-entry-passkey"));
for (const card of document.querySelectorAll("[data-passkey-card]")) {
  card.querySelector(".passkey-enroll").addEventListener("click", () => onEnroll(card));
}
showPasskeyLogin(document.querySelector("#passkey-login"));
logoutButton.addEventListener("click", onLogout);
adminLogoutButton.addEventListener("click", onLogout);
adminWeekInput.addEventListener("change", onAdminWeekChange);
clockInButton.addEventListener("click", () => onClock("in"));
clockOutButton.addEventListener("click", () => onClock("out"));
retryGpsButton.addEventListener("click", onRetryGps);
timesheetForm.addEventListener("submit", onSubmit);

const changePinForm = document.querySelector("#change-pin-form");
if (changePinForm) {
  changePinForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const errorEl = document.querySelector("#change-pin-error");
    const successEl = document.querySelector("#change-pin-success");
    const submit = document.querySelector("#change-pin-submit");
    errorEl.hidden = true;
    successEl.hidden = true;
    submit.disabled = true;
    try {
      const data = await api("/api/pin", {
        method: "POST",
        body: {
          currentPin: changePinForm.currentPin.value,
          newPin: changePinForm.newPin.value,
          repeatPin: changePinForm.repeatPin.value,
        },
      });
      changePinForm.reset();
      successEl.hidden = false;
      successEl.textContent = t(data.message || "PIN changed.");
    } catch (error) {
      if (error.status === 401) return;
      errorEl.hidden = false;
      errorEl.textContent = translateError(error.message || "Could not change the PIN.");
    } finally {
      submit.disabled = false;
    }
  });
}

if (state.token) {
  loadWorkspace().catch((error) => {
    if (error.status !== 401) showLogin(translateError(error.message || "Login required."));
  });
}

onLanguageChange(() => {
  if (!loginView.hidden) {
    loginSubmit.textContent = loginSubmit.disabled ? t("Logging in…") : t("Log in");
    if (companyLoginSubmit) {
      companyLoginSubmit.textContent = companyLoginSubmit.disabled ? t("Logging in…") : t("Log in");
    }
    if (adminEntrySubmit) {
      adminEntrySubmit.textContent = adminEntrySubmit.disabled ? t("Logging in…") : t("Log in");
    }
    const passkeyButton = document.querySelector("#passkey-login");
    if (!passkeyButton.hidden && !passkeyButton.disabled) {
      passkeyButton.textContent = t("Sign in with fingerprint or face");
    }
    const adminPasskeyButton = document.querySelector("#admin-entry-passkey");
    if (adminPasskeyButton && !adminPasskeyButton.hidden && !adminPasskeyButton.disabled) {
      adminPasskeyButton.textContent = t("Sign in with fingerprint or face");
    }
  }
  if (state.me) {
    refreshPasskeyCards().catch((error) => {
      if (error.status === 401) return;
    });
  }
  paintLocation();
  if (isOfficeAdmin(state.me?.role) && !adminView.hidden) {
    adminSession.textContent = t("Signed in as {name}", { name: state.me.name });
    loadAdminWeek().catch((error) => {
      if (error.status === 401) return;
      adminError.hidden = false;
      adminError.textContent = translateError(error.message);
    });
    return;
  }
  if (state.me && !appView.hidden) {
    sessionName.textContent = t("Signed in as {name}", { name: state.me.name });
    if (state.week) applyWeek(state.week);
    tick();
  }
});
