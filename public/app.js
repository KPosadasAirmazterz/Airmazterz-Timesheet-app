import { chicagoWallToIso, renderAdminBoard } from "./admin.js";
import { snapToSunday, isValidISODate } from "./shared/dates.js";
import { captureLocation, GPS_OPTIONS } from "./location.js";

const TOKEN_KEY = "airmazterz.session";
const OLD_CLOCK_KEY = "airmazterz-timesheet-clock";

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
const notesInput = document.querySelector("#notes");
const signatureInput = document.querySelector("#signature");
const signatureDateInput = document.querySelector("#signature-date");
const timesheetForm = document.querySelector("#timesheet-form");
const submitButton = document.querySelector("#submit-timesheet");
const approvalStatus = document.querySelector("#approval-status");
const banner = document.querySelector("#form-banner");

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

function chicagoToday() {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = {};
  for (const part of fmt.formatToParts(new Date())) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function formatCalendar(iso) {
  if (!isValidISODate(iso)) return iso || "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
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

function formatClockTime(iso) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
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
  loginSubmit.textContent = "Log in";
}

function showApp() {
  loginView.hidden = true;
  if (state.me.role === "admin") {
    appView.hidden = true;
    adminView.hidden = false;
    adminSession.textContent = `Signed in as ${state.me.name}`;
    return;
  }
  adminView.hidden = true;
  appView.hidden = false;
  sessionName.textContent = `Signed in as ${state.me.name}`;
  if (!signatureDateInput.value) signatureDateInput.value = chicagoToday();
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
    showLogin(data?.error || "Login required.");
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
      setLocationText(`Getting a GPS fix… (try ${attempt} of 2)`, "warn");
    },
  });
}

function describeLocation(location) {
  if (location.status === "captured") {
    const lead = location.reused ? "Using a recent fix" : "GPS ready";
    return { text: `${lead}: ${formatFix(location)}`, kind: "good" };
  }
  return { text: `No location: ${location.reason}`, kind: "warn" };
}

function mapLink(latitude, longitude) {
  const link = document.createElement("a");
  const url = new URL("https://www.google.com/maps");
  url.searchParams.set("q", `${latitude},${longitude}`);
  link.href = url.href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Map";
  return link;
}

function locationLine(label, location) {
  const line = document.createElement("p");
  line.className = "loc-line";
  if (location && location.status === "captured" && location.latitude != null && location.longitude != null) {
    line.append(`${label}: ${formatFix(location)} `);
    line.append(mapLink(location.latitude, location.longitude));
    return line;
  }
  const reason = location?.reason ? ` (${location.reason})` : "";
  line.textContent = `${label}: No location${reason}`;
  return line;
}

function renderPunches(punches) {
  punchLog.replaceChildren();
  if (!punches || punches.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No punches for this week.";
    punchLog.append(empty);
    return;
  }
  for (const punch of punches) {
    const item = document.createElement("li");
    item.className = "punch";
    const when = document.createElement("p");
    when.className = "punch-when";
    const end = punch.clockOutAt ? formatClockTime(punch.clockOutAt) : "still in";
    when.textContent = `${formatWhen(punch.clockInAt)} – ${end}`;
    const hours = document.createElement("p");
    hours.className = "punch-hours";
    hours.textContent = `${formatHours(punch.hours)} h · ${punch.projectName}`;
    item.append(when, hours, locationLine("In", punch.clockInLocation));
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
    label.textContent = day.day;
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
  weekHelp.textContent = `Monday ${formatCalendar(week.weekStart)} through Sunday ${formatCalendar(week.weekEnding)}, Central Time.`;
  showAssignment(projectName, noProject, week.projectName);
  showAssignment(foremanName, noForeman, week.foreman);
  if (week.submission?.approvedAt) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = `Approved by ${week.submission.approvedBy} on ${formatWhen(week.submission.approvedAt)}.`;
  } else if (week.submission) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = "Waiting for approval";
  } else if (week.reset) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = "The office changed your hours. You'll need to sign again.";
  } else if (week.flag) {
    approvalStatus.hidden = false;
    approvalStatus.textContent = "Your foreman flagged this week. The office will review it; you'll need to sign again.";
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
    clockStatus.textContent = "You are clocked out.";
    openNote.hidden = true;
    openNote.textContent = "";
  } else {
    clockStatus.textContent = `Clocked in since ${formatWhen(week.openPunch.clockInAt)} on ${week.openPunch.projectName}.`;
    openNote.hidden = false;
    openNote.textContent = week.openPunch.inThisWeek
      ? "These hours are added to the week when you clock out."
      : "This open punch started before this week. Clock out still saves it.";
  }
  updateButtons();
  if (state.holdBanner) return;
  if (week.submission) {
    setBanner(
      "info",
      "Timesheet already submitted",
      `Submission ID ${week.submission.id}. Regular ${formatHours(week.submission.regular)}, overtime ${formatHours(week.submission.overtime)}, total ${formatHours(week.submission.total)}.`,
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
  liveClock.textContent = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(now);
  liveDate.textContent = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now);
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
  adminWeekHelp.textContent = `Monday ${formatCalendar(payload.weekStart)} through Sunday ${formatCalendar(payload.weekEnding)}, Central Time.`;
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
      adminError.textContent = "Enter a reason before fixing the hours.";
      return;
    }
    adminError.hidden = true;
    correct.dataset.confirmPunch = correct.dataset.correctPunch;
    delete correct.dataset.correctPunch;
    correct.textContent = "Confirm";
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
          clockInAt: chicagoWallToIso(confirmFix.closest(".punch").querySelector(".correct-in").value),
          clockOutAt: chicagoWallToIso(confirmFix.closest(".punch").querySelector(".correct-out").value),
          reason: confirmFix.closest(".punch").querySelector(".correct-reason").value.trim(),
        },
      });
  run
    .then(() => loadAdminWeek())
    .catch((error) => {
      if (error.status !== 401) {
        adminError.hidden = false;
        adminError.textContent = error.message;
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
    adminError.textContent = error.message;
  }
}

async function loadWorkspace() {
  const me = await api("/api/me");
  state.me = me;
  showApp();
  if (me.role === "admin") {
    await loadAdminWeek();
    return;
  }
  await refreshWeek();
}

async function onLogin(event) {
  event.preventDefault();
  loginError.hidden = true;
  loginSubmit.disabled = true;
  loginSubmit.textContent = "Logging in…";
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
      loginError.hidden = false;
      loginError.textContent = data.error || "Login failed.";
      loginSubmit.disabled = false;
      loginSubmit.textContent = "Log in";
      return;
    }
    clearLocalPunchData();
    state.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, data.token);
    loginPin.value = "";
    await loadWorkspace();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = error.message || "Login failed.";
    loginSubmit.disabled = false;
    loginSubmit.textContent = "Log in";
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
    setBanner("failure", "Clock in failed", "No project assigned yet. Contact the office.");
    return;
  }
  state.busy = true;
  updateButtons();
  try {
    const location = await readLocation();
    const described = describeLocation(location);
    setLocationText(described.text, described.kind);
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
    const saved =
      location.status === "captured"
        ? `Location saved (${formatFix(location)}).`
        : `Saved with no location: ${location.reason}`;
    setLocationText(action === "in" ? `Clocked in. ${saved}` : `Clocked out. ${saved}`, described.kind);
  } catch (error) {
    if (error.status !== 401) {
      setBanner("failure", action === "in" ? "Clock in failed" : "Clock out failed", error.message);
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
    const described = describeLocation(location);
    setLocationText(described.text, described.kind);
  } finally {
    state.busy = false;
    updateButtons();
  }
}

function validateTimesheet() {
  if (!state.week?.projectId) return "No project assigned yet. Contact the office.";
  if (!state.week?.foreman) return "No foreman assigned yet. Contact the office.";
  if (!signatureInput.value.trim()) return "Signature is required.";
  if (!state.week || Number(state.week.total) <= 0) {
    return "This week has no hours for that project. Clock in and out before submitting.";
  }
  return "";
}

async function onSubmit(event) {
  event.preventDefault();
  const problem = validateTimesheet();
  if (problem) {
    setBanner("failure", "Timesheet was not submitted", problem);
    return;
  }
  state.busy = true;
  updateButtons();
  try {
    const result = await api("/api/timesheets", {
      method: "POST",
      body: {
        notes: notesInput.value,
        signature: signatureInput.value,
        signatureDate: signatureDateInput.value,
      },
    });
    notesInput.value = "";
    signatureInput.value = "";
    state.holdBanner = true;
    setBanner(
      "success",
      "Timesheet submitted",
      `Submission ID ${result.id}. Regular ${formatHours(result.regular)}, overtime ${formatHours(result.overtime)}, total ${formatHours(result.total)}.`,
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
      setBanner("failure", "Timesheet was not submitted", error.message);
    }
  } finally {
    state.busy = false;
    updateButtons();
  }
}

loginForm.addEventListener("submit", onLogin);
logoutButton.addEventListener("click", onLogout);
adminLogoutButton.addEventListener("click", onLogout);
adminWeekInput.addEventListener("change", onAdminWeekChange);
clockInButton.addEventListener("click", () => onClock("in"));
clockOutButton.addEventListener("click", () => onClock("out"));
retryGpsButton.addEventListener("click", onRetryGps);
timesheetForm.addEventListener("submit", onSubmit);

if (state.token) {
  loadWorkspace().catch((error) => {
    if (error.status !== 401) showLogin(error.message || "Login required.");
  });
}
