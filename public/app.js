import { renderAdminBoard } from "./admin.js";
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
const weekInput = document.querySelector("#week-ending");
const weekHelp = document.querySelector("#week-help");
const projectSelect = document.querySelector("#project");
const foremanInput = document.querySelector("#foreman");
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
const regularTotal = document.querySelector("#regular-total");
const overtimeTotal = document.querySelector("#overtime-total");
const grandTotal = document.querySelector("#grand-total");
const overtimeCard = overtimeTotal.closest("div");
const notesInput = document.querySelector("#notes");
const signatureInput = document.querySelector("#signature");
const signatureDateInput = document.querySelector("#signature-date");
const timesheetForm = document.querySelector("#timesheet-form");
const submitButton = document.querySelector("#submit-timesheet");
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

function fillProjects(projects) {
  const previous = projectSelect.value;
  projectSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = projects.length ? "Select a project" : "No projects yet";
  projectSelect.append(placeholder);
  for (const project of projects) {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.name;
    projectSelect.append(option);
  }
  if (previous && projects.some((project) => project.id === previous)) {
    projectSelect.value = previous;
  }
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
    empty.textContent = projectSelect.value
      ? "No punches for this project this week."
      : "Choose a project to see this week's punches.";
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
  const hasProject = Boolean(projectSelect.value);
  clockInButton.disabled = state.busy || open || !hasProject;
  clockOutButton.disabled = state.busy || !open;
  retryGpsButton.disabled = state.busy;
  submitButton.disabled = state.busy || Boolean(state.week?.submission);
}

function applyWeek(week) {
  state.week = week;
  if (week.weekEnding && weekInput.value !== week.weekEnding) weekInput.value = week.weekEnding;
  weekHelp.textContent = `Monday ${formatCalendar(week.weekStart)} through Sunday ${formatCalendar(week.weekEnding)}, Central Time.`;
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
      : "This open punch started outside the selected week. Clock out still saves it.";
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

function weekPath() {
  const params = new URLSearchParams();
  if (weekInput.value && isValidISODate(weekInput.value)) params.set("weekEnding", weekInput.value);
  if (projectSelect.value) params.set("projectId", projectSelect.value);
  const query = params.toString();
  return query ? `/api/week?${query}` : "/api/week";
}

async function refreshWeek() {
  const week = await api(weekPath());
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
  renderAdminBoard(adminRows, adminEmpty, payload);
}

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
  const projectPayload = await api("/api/projects");
  fillProjects(projectPayload.projects || []);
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
  if (action === "in" && !projectSelect.value) {
    setBanner("failure", "Clock in failed", "Choose a project before clocking in.");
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
      body: {
        action,
        projectId: projectSelect.value,
        weekEnding: weekInput.value,
        location,
      },
    });
    if (result.week) applyWeek(result.week);
    else await refreshWeek();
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
  if (!weekInput.value) return "Week ending is required.";
  if (!isSunday(weekInput.value)) return "Week ending must be the Sunday that ends the week.";
  if (!projectSelect.value) return "Choose a project.";
  if (!foremanInput.value.trim()) return "Foreman is required.";
  if (!signatureInput.value.trim()) return "Signature is required.";
  if (!state.week || Number(state.week.total) <= 0) {
    return "This week has no hours for that project. Clock in and out before submitting.";
  }
  return "";
}

function isSunday(iso) {
  return snapToSunday(iso) === iso;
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
        weekEnding: weekInput.value,
        projectId: projectSelect.value,
        foreman: foremanInput.value,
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

async function onWeekChange() {
  if (weekInput.value && isValidISODate(weekInput.value)) {
    const snapped = snapToSunday(weekInput.value);
    if (snapped && snapped !== weekInput.value) weekInput.value = snapped;
  }
  try {
    await refreshWeek();
  } catch (error) {
    if (error.status !== 401) setBanner("failure", "Could not load this week", error.message);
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

loginForm.addEventListener("submit", onLogin);
logoutButton.addEventListener("click", onLogout);
adminLogoutButton.addEventListener("click", onLogout);
adminWeekInput.addEventListener("change", onAdminWeekChange);
weekInput.addEventListener("change", onWeekChange);
projectSelect.addEventListener("change", onWeekChange);
clockInButton.addEventListener("click", () => onClock("in"));
clockOutButton.addEventListener("click", () => onClock("out"));
retryGpsButton.addEventListener("click", onRetryGps);
timesheetForm.addEventListener("submit", onSubmit);

if (state.token) {
  loadWorkspace().catch((error) => {
    if (error.status !== 401) showLogin(error.message || "Login required.");
  });
}
