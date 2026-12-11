import { isValidISODate, snapToSunday } from "./shared/dates.js";

const TOKEN_KEY = "airmazterz.portal";

const loginView = document.querySelector("#login-view");
const appView = document.querySelector("#app-view");
const loginForm = document.querySelector("#login-form");
const loginUsername = document.querySelector("#login-username");
const loginPassword = document.querySelector("#login-password");
const loginError = document.querySelector("#login-error");
const loginSubmit = document.querySelector("#login-submit");
const logoutButton = document.querySelector("#logout");
const sessionName = document.querySelector("#session-name");
const companyName = document.querySelector("#company-name");
const weekInput = document.querySelector("#week-ending");
const weekHelp = document.querySelector("#week-help");
const projectList = document.querySelector("#project-list");
const portalEmpty = document.querySelector("#portal-empty");
const portalError = document.querySelector("#portal-error");

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  client: null,
};

function formatCalendar(iso) {
  if (!isValidISODate(iso)) return iso || "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function showLogin(message) {
  state.client = null;
  appView.hidden = true;
  loginView.hidden = false;
  loginError.hidden = !message;
  loginError.textContent = message || "";
  loginSubmit.disabled = false;
  loginSubmit.textContent = "Log in";
}

function showApp() {
  loginView.hidden = true;
  appView.hidden = false;
  sessionName.textContent = `Signed in as ${state.client.name}`;
  companyName.textContent = state.client.company.name;
}

async function api(path) {
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let response;
  try {
    response = await fetch(path, { headers });
  } catch {
    const error = new Error("Could not reach the server.");
    error.status = 0;
    throw error;
  }
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (response.status === 401) {
    state.token = "";
    sessionStorage.removeItem(TOKEN_KEY);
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

function metric(label, value, hot) {
  const box = document.createElement("div");
  if (hot) box.className = "hot";
  const caption = document.createElement("span");
  caption.textContent = label;
  const strong = document.createElement("strong");
  strong.textContent = formatHours(value);
  box.append(caption, strong);
  return box;
}

function renderWeek(payload) {
  portalError.hidden = true;
  if (weekInput.value !== payload.weekEnding) weekInput.value = payload.weekEnding;
  weekHelp.textContent = `Monday ${formatCalendar(payload.weekStart)} through Sunday ${formatCalendar(payload.weekEnding)}, Central Time.`;
  projectList.replaceChildren();
  const projects = payload.projects || [];
  portalEmpty.hidden = projects.length > 0;
  for (const project of projects) {
    const section = document.createElement("section");
    section.className = "card";
    const heading = document.createElement("h2");
    heading.textContent = project.name;
    const metrics = document.createElement("div");
    metrics.className = "metrics";
    metrics.append(
      metric("Regular", project.regular, false),
      metric("Overtime", project.overtime, true),
      metric("Total", project.total, false),
    );
    const onSite = document.createElement("h3");
    onSite.textContent = "On site";
    section.append(heading, metrics, onSite);
    const workers = project.workers || [];
    if (workers.length === 0) {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.textContent = "No closed hours on this job site for this week.";
      section.append(empty);
    } else {
      const list = document.createElement("ul");
      list.className = "punch-log";
      for (const worker of workers) {
        const item = document.createElement("li");
        item.className = "punch";
        const name = document.createElement("p");
        name.className = "punch-when";
        name.textContent = worker.name;
        const hours = document.createElement("p");
        hours.className = "punch-hours";
        hours.textContent = `Regular ${formatHours(worker.regular)} · Overtime ${formatHours(worker.overtime)} · Total ${formatHours(worker.total)}`;
        item.append(name, hours);
        list.append(item);
      }
      section.append(list);
    }
    projectList.append(section);
  }
}

async function loadWeek() {
  const params = new URLSearchParams();
  if (weekInput.value && isValidISODate(weekInput.value)) params.set("weekEnding", weekInput.value);
  const query = params.toString();
  const payload = await api(query ? `/api/portal/week?${query}` : "/api/portal/week");
  renderWeek(payload);
}

async function onWeekChange() {
  if (weekInput.value && isValidISODate(weekInput.value)) {
    const snapped = snapToSunday(weekInput.value);
    if (snapped && snapped !== weekInput.value) weekInput.value = snapped;
  }
  try {
    await loadWeek();
  } catch (error) {
    if (error.status === 401) return;
    portalError.hidden = false;
    portalError.textContent = error.message;
  }
}

async function boot() {
  if (!state.token) {
    showLogin("");
    return;
  }
  try {
    state.client = await api("/api/portal/me");
    showApp();
    await loadWeek();
  } catch (error) {
    if (error.status !== 401) {
      showLogin(error.message || "Login required.");
    }
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginError.hidden = true;
  loginSubmit.disabled = true;
  loginSubmit.textContent = "Logging in…";
  try {
    const response = await fetch("/api/portal/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: loginUsername.value.trim(),
        password: loginPassword.value,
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
    state.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, data.token);
    loginPassword.value = "";
    state.client = data.client;
    showApp();
    await loadWeek();
  } catch (error) {
    loginError.hidden = false;
    loginError.textContent = error.message || "Login failed.";
    loginSubmit.disabled = false;
    loginSubmit.textContent = "Log in";
  }
});

logoutButton.addEventListener("click", async () => {
  const token = state.token;
  state.token = "";
  sessionStorage.removeItem(TOKEN_KEY);
  showLogin("");
  if (!token) return;
  try {
    await fetch("/api/portal/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // The browser copy of the session is already gone.
  }
});

weekInput.addEventListener("change", onWeekChange);
boot();
