import { isValidISODate, snapToSunday } from "./shared/dates.js";
import { formatMoney, invoiceFigures } from "./shared/invoice-table.js";
import { PAYMENT_TERMS } from "./shared/payment-terms.js";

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
const invoiceList = document.querySelector("#invoice-list");
const invoiceEmpty = document.querySelector("#invoice-empty");
const invoiceError = document.querySelector("#invoice-error");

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

function field(labelText, control) {
  const label = document.createElement("label");
  label.append(labelText, control);
  return label;
}

function renderInvoices(payload) {
  invoiceError.hidden = true;
  invoiceList.replaceChildren();
  const invoices = payload.invoices || [];
  invoiceEmpty.hidden = invoices.length > 0;
  for (const invoice of invoices) {
    const section = document.createElement("section");
    section.className = "card";
    section.dataset.invoiceId = invoice.id;
    section.dataset.status = invoice.status;
    const heading = document.createElement("h3");
    heading.textContent = `${invoice.number} · week ending ${invoice.weekEnding}`;
    const status = document.createElement("p");
    status.className = "hint";
    status.textContent = invoice.statusLabel;
    section.append(heading, status, invoiceFigures(invoice));
    const terms = document.createElement("p");
    terms.className = "payment-terms";
    terms.textContent = PAYMENT_TERMS;
    section.append(terms);
    if (invoice.payment) {
      const notice = document.createElement("p");
      notice.className = "hint";
      notice.textContent = `Payment notice recorded: ${invoice.payment.methodLabel} ${formatMoney(invoice.payment.amount)} · ${invoice.payment.reference} · ${invoice.payment.date}. Airmazterz confirms when it is received.`;
      section.append(notice);
    }
    if (invoice.status === "sent") {
      const form = document.createElement("form");
      form.className = "pay-form";
      form.dataset.payInvoice = invoice.id;
      const method = document.createElement("select");
      method.name = "payMethod";
      for (const option of [
        { value: "ach", label: "ACH" },
        { value: "check", label: "Check" },
        { value: "other", label: "Other" },
      ]) {
        const node = document.createElement("option");
        node.value = option.value;
        node.textContent = option.label;
        method.append(node);
      }
      const amount = document.createElement("input");
      amount.name = "amount";
      amount.type = "text";
      amount.inputMode = "decimal";
      amount.required = true;
      amount.autocomplete = "off";
      amount.value = invoice.total == null ? "" : String(invoice.total);
      const reference = document.createElement("input");
      reference.name = "reference";
      reference.type = "text";
      reference.required = true;
      reference.maxLength = 80;
      reference.autocomplete = "off";
      const date = document.createElement("input");
      date.name = "date";
      date.type = "date";
      date.required = true;
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.className = "primary-dark";
      submit.textContent = "Pay";
      const note = document.createElement("p");
      note.className = "hint";
      note.textContent = "Pay records your payment notice. It does not charge a card or bank account.";
      form.append(
        field("Method", method),
        field("Amount", amount),
        field("Reference / confirmation number", reference),
        field("Date", date),
        note,
        submit,
      );
      section.append(form);
    }
    const print = document.createElement("a");
    print.className = "ghost";
    print.href = `/portal/invoices/${invoice.id}`;
    print.textContent = "Printable invoice";
    section.append(print);
    invoiceList.append(section);
  }
}

async function loadInvoices() {
  const payload = await api("/api/portal/invoices");
  renderInvoices(payload);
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
    await loadInvoices();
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
    await loadInvoices();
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

invoiceList.addEventListener("submit", async (event) => {
  const form = event.target;
  if (!form.dataset.payInvoice) return;
  event.preventDefault();
  invoiceError.hidden = true;
  const submit = form.querySelector("button");
  submit.disabled = true;
  try {
    const data = new FormData(form);
    await api(`/api/portal/invoices/${form.dataset.payInvoice}/pay`, {
      method: "POST",
      body: {
        method: data.get("payMethod"),
        amount: data.get("amount"),
        reference: data.get("reference"),
        date: data.get("date"),
      },
    });
    await loadInvoices();
  } catch (error) {
    if (error.status === 401) return;
    invoiceError.hidden = false;
    invoiceError.textContent = error.message;
    submit.disabled = false;
  }
});

boot();
