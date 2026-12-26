import { chicagoWallToIso, overtimeBadgeLabel, punchEditForm, punchWallToIso } from "./admin.js";
import { renderMapPreview } from "./map-preview.js";
import { activitySummary, nameIndex, redactRecord } from "./activity-text.js";
import { locale, onLanguageChange, t, translateClockLabel, translateError } from "./i18n.js";
import { deletionBody } from "./retention-confirm.js";
import { renderInvoice } from "./invoice-view.js";
import {
  enrollPasskey,
  paintPasskeyCard,
  passkeySupported,
  rememberPasskeyId,
  savedPasskeyId,
  showPasskeyLogin,
  signInWithPasskey,
} from "./passkey.js";
import { addDays, isFriday, isValidISODate, snapToWeekEnding } from "./shared/dates.js";
import { formatPunchWhen } from "./shared/timezone.js";
import { randomPin } from "./shared/pin.js";
import { fillBlankCompanyFields } from "./shared/proposal-fill.js";
import { applyTradeValue, bindTradeOther, fillTradeSelect, resolvedTrade } from "./shared/trades.js";
import { isOfficeAdmin, isSuperAdmin } from "./shared/roles.js";
import { fillWorkerDrop, setRowOpen, workerRow } from "./worker-quick.js";

const TOKEN_KEY = "airmazterz.session";
const REFRESH_MS = 60_000;

const gate = document.querySelector("#gate");
const dash = document.querySelector("#dash");
const who = document.querySelector("#who");
const navWho = document.querySelector("#nav-who");
const scopeSwitch = document.querySelector("#scope-switch");
const companyListSwitch = document.querySelector("#company-list-switch");
const dashError = document.querySelector("#dash-error");
const dashStatus = document.querySelector("#dash-status");
const panels = {
  out: document.querySelector("#panel-out"),
  mailbox: document.querySelector("#panel-mailbox"),
  invoice: document.querySelector("#panel-invoice"),
  companies: document.querySelector("#panel-companies"),
  roster: document.querySelector("#panel-roster"),
  activity: document.querySelector("#panel-activity"),
  password: document.querySelector("#panel-password"),
  admins: document.querySelector("#panel-admins"),
  phones: document.querySelector("#panel-phones"),
  keys: document.querySelector("#panel-keys"),
  records: document.querySelector("#panel-records"),
};

const TABS = ["out", "mailbox", "invoice", "companies", "roster", "activity", "password", "admins", "phones", "keys", "records"];
const FILE_ACCEPT = ".pdf,.png,.jpg,.jpeg,.gif,.webp,.doc,.docx,.xls,.xlsx";

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  me: null,
  tab: "out",
  scope: "mine",
  workerId: null,
  returnTab: null,
  timer: null,
  busy: false,
  revealedKey: null,
  revealedInvite: null,
  invoice: null,
  retention: null,
  pendingDelete: null,
  pendingCompanyDelete: null,
  pendingCompanyArchive: null,
  companyArchived: false,
  bound: false,
  passkeyReady: false,
  companyTab: null,
  rosterCompanies: [],
  companiesPayload: null,
  assignmentsPayload: null,
  rosterPayload: null,
  rosterQuery: "",
  rosterStatus: "all",
  rosterCompany: "",
  rosterView: "list",
  companyOpenWorker: null,
  companyHoursWeek: "",
  editingPunchId: null,
};

function armConfirm(button, message, nextFlag, id) {
  button.before(el("p", "hint confirm-copy", message));
  button.textContent = t("Confirm");
  button.dataset[nextFlag] = id;
  delete button.dataset.deactivateWorker;
  delete button.dataset.reactivateWorker;
  delete button.dataset.deactivateSite;
}

function canEditRates() {
  return isSuperAdmin(state.me?.role);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function field(labelText, control, className) {
  const label = el("label", className);
  label.append(labelText, control);
  return label;
}

function tradePicker(stored = "") {
  const wrap = el("div", "trade-picker");
  const select = document.createElement("select");
  select.name = "trade";
  fillTradeSelect(select, { blankLabel: t("Select a trade"), translate: t });
  const otherWrap = el("div", "trade-other");
  const other = document.createElement("input");
  other.name = "tradeOther";
  other.maxLength = 80;
  other.autocomplete = "off";
  otherWrap.append(other);
  wrap.append(select, otherWrap);
  applyTradeValue(select, other, otherWrap, stored);
  bindTradeOther(select, otherWrap);
  return wrap;
}

function tradeFromForm(form) {
  return {
    trade: form.querySelector("[name=trade]")?.value || "",
    tradeOther: form.querySelector("[name=tradeOther]")?.value.trim() || "",
  };
}

function pinBox({ className, prefill = false, placeholder = "" } = {}) {
  const input = document.createElement("input");
  if (className) input.className = className;
  input.type = "text";
  input.inputMode = "numeric";
  input.maxLength = 8;
  input.autocomplete = "off";
  input.spellcheck = false;
  if (placeholder) input.placeholder = placeholder;
  if (prefill) input.value = randomPin();
  const button = el("button", "ghost", t("Random PIN"));
  button.type = "button";
  button.dataset.randomPin = "1";
  button.addEventListener("click", () => {
    input.value = randomPin();
    input.focus();
  });
  const wrap = el("div", "pin-field");
  wrap.append(input, button);
  return { input, wrap };
}

function showPinResult(slot, result) {
  slot.hidden = false;
  slot.textContent = result.viewable ? result.pin : t(result.message || "Not viewable – set a new PIN to view");
}

function billRateRow({ trade = "", rate = "", snippet = "" } = {}) {
  const row = el("div", "proposal-rate");
  const tradeInput = document.createElement("input");
  tradeInput.name = "trade";
  tradeInput.maxLength = 80;
  tradeInput.autocomplete = "off";
  tradeInput.value = trade;
  const rateInput = document.createElement("input");
  rateInput.name = "rate";
  rateInput.inputMode = "decimal";
  rateInput.maxLength = 12;
  rateInput.autocomplete = "off";
  rateInput.value = rate === "" || rate == null ? "" : String(rate);
  const remove = el("button", "ghost", t("Remove"));
  remove.type = "button";
  remove.dataset.removeRate = "1";
  row.append(field(t("Trade or position"), tradeInput), field(t("Bill rate"), rateInput), remove);
  if (snippet) {
    row.classList.add("proposal-filled");
    row.append(el("p", "proposal-snippet", t("From the proposal: {snippet}", { snippet })));
  }
  return row;
}

function readBillRates(form) {
  return [...form.querySelectorAll(".proposal-rate")]
    .map((row) => ({
      trade: row.querySelector("[name=trade]").value,
      rate: row.querySelector("[name=rate]").value,
    }))
    .filter((row) => row.trade.trim() || String(row.rate).trim());
}

function fillProposalField(input, source) {
  const value = source?.value || "";
  input.value = value;
  const label = input.closest("label");
  if (!label) return;
  label.classList.remove("proposal-filled");
  const old = label.querySelector(".proposal-snippet");
  if (old) old.remove();
  if (!value) return;
  label.classList.add("proposal-filled");
  label.append(el("span", "proposal-snippet", t("From the proposal: {snippet}", { snippet: source.snippet || value })));
}

const PROPOSAL_INPUTS = ["name", "contactName", "phone", "email", "city", "address", "overtimeTerms"];

function skippedProposalText(skipped) {
  if (!skipped?.length) return "";
  const names = skipped.map((item) =>
    item.field === "billRate" ? `${item.label} ${t("Bill rate")}` : t(item.label),
  );
  return t("Left as entered: {fields}.", { fields: names.join(", ") });
}

function setProposalSkip(form, skipped) {
  let note = form.querySelector(".proposal-skip");
  if (!note) {
    note = el("p", "hint span-2 proposal-skip");
    const uploadRow = form.querySelector(".proposal-actions");
    if (uploadRow) uploadRow.insertAdjacentElement("afterend", note);
    else form.prepend(note);
  }
  const message = skippedProposalText(skipped);
  note.hidden = !message;
  note.textContent = message;
}

function applyBillRates(form, rates) {
  const list = form.querySelector(".bill-rates");
  if (!list || !rates?.length) return 0;
  const rows = [...list.querySelectorAll(".proposal-rate")];
  let wrote = 0;
  for (const rate of rates) {
    const trade = rate.trade.trim().toLowerCase();
    const match = rows.find((row) => row.querySelector("[name=trade]").value.trim().toLowerCase() === trade);
    if (match) {
      const rateInput = match.querySelector("[name=rate]");
      if (String(rateInput.value).trim()) continue;
      rateInput.value = String(rate.rate);
      match.classList.add("proposal-filled");
      if (!match.querySelector(".proposal-snippet")) {
        match.append(el("p", "proposal-snippet", t("From the proposal: {snippet}", { snippet: rate.snippet || rate.trade })));
      }
      wrote += 1;
      continue;
    }
    const empty = rows.find(
      (row) => !row.dataset.filledRate && !row.querySelector("[name=trade]").value.trim() && !row.querySelector("[name=rate]").value.trim(),
    );
    if (empty) {
      empty.dataset.filledRate = "1";
      empty.querySelector("[name=trade]").value = rate.trade;
      empty.querySelector("[name=rate]").value = String(rate.rate);
      empty.classList.add("proposal-filled");
      empty.append(el("p", "proposal-snippet", t("From the proposal: {snippet}", { snippet: rate.snippet || rate.trade })));
      wrote += 1;
      continue;
    }
    list.append(billRateRow({ trade: rate.trade, rate: rate.rate, snippet: rate.snippet }));
    wrote += 1;
  }
  return wrote;
}

function applyProposal(form, result) {
  const decision = fillBlankCompanyFields(captureCompanyFields(form), result.fields || {});
  let wrote = 0;
  for (const name of PROPOSAL_INPUTS) {
    const source = decision.fill[name];
    const input = form.elements[name];
    if (!source?.value || !input) continue;
    fillProposalField(input, source);
    wrote += 1;
  }
  wrote += applyBillRates(form, decision.billRates);
  setProposalSkip(form, decision.skipped);
  return { wrote, skipped: decision.skipped };
}

function captureCompanyFields(form) {
  return {
    name: form.elements.name.value,
    contactName: form.elements.contactName.value,
    phone: form.elements.phone.value,
    email: form.elements.email?.value || "",
    city: form.elements.city?.value || "",
    address: form.elements.address?.value || "",
    overtimeTerms: form.elements.overtimeTerms.value,
    billRates: readBillRates(form).map((rate) => ({ trade: rate.trade, rate: rate.rate })),
  };
}

function clearProposalMarks(form) {
  for (const name of PROPOSAL_INPUTS) {
    const label = form.elements[name]?.closest("label");
    if (!label) continue;
    label.classList.remove("proposal-filled");
    label.querySelector(".proposal-snippet")?.remove();
  }
}

function restoreCompanyFields(form, saved) {
  form.elements.name.value = saved.name;
  form.elements.contactName.value = saved.contactName;
  form.elements.phone.value = saved.phone;
  if (form.elements.email) form.elements.email.value = saved.email || "";
  if (form.elements.city) form.elements.city.value = saved.city || "";
  if (form.elements.address) form.elements.address.value = saved.address || "";
  form.elements.overtimeTerms.value = saved.overtimeTerms;
  clearProposalMarks(form);
  setProposalSkip(form, []);
  const list = form.querySelector(".bill-rates");
  list.replaceChildren();
  for (const rate of saved.billRates) list.append(billRateRow(rate));
}

function appendOvertimeOnly(form) {
  const overtime = document.createElement("textarea");
  overtime.name = "overtimeTerms";
  overtime.maxLength = 500;
  overtime.value = "";
  form.append(field(t("Overtime terms"), overtime, "span-2"));
  return overtime;
}

function appendBillRateEditor(form, rates) {
  const overtime = appendOvertimeOnly(form);
  const list = el("div", "bill-rates span-2");
  for (const rate of rates || []) list.append(billRateRow(rate));
  const add = el("button", "ghost", t("Add bill rate"));
  add.type = "button";
  add.dataset.addRate = "1";
  const addWrap = el("div", "span-2");
  addWrap.append(add);
  form.append(list, addWrap);
  return overtime;
}

function selectEl(options, selected) {
  const select = document.createElement("select");
  for (const option of options) {
    const node = document.createElement("option");
    node.value = option.value;
    node.textContent = option.label;
    if (option.value === selected) node.selected = true;
    select.append(node);
  }
  return select;
}

function formatWhen(iso) {
  if (!iso) return t("Never");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale(), {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function formatPunchTime(iso, timeZone) {
  if (!iso) return "—";
  return formatPunchWhen(iso, timeZone, locale());
}

function missedPunchTimeZone(form) {
  const site = form.elements.projectId;
  const worker = form.elements.employeeId;
  if (site?.value) return site.selectedOptions[0]?.dataset.timeZone || "America/Chicago";
  const assigned = worker?.selectedOptions[0]?.dataset.projectId;
  if (assigned) {
    const match = [...(site?.options || [])].find((option) => option.value === assigned);
    if (match?.dataset.timeZone) return match.dataset.timeZone;
  }
  return "America/Chicago";
}

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function formatPay(value) {
  if (value == null || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `$${number.toFixed(2)}`;
}

function ownerText(owner) {
  if (!owner) return t("No owner yet");
  return owner.username ? `${owner.name} (${owner.username})` : owner.name;
}

function setError(message) {
  dashError.hidden = !message;
  dashError.textContent = message ? translateError(message) : "";
}

function setStatus(message) {
  dashStatus.textContent = message || "";
}

function goCrew() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  location.replace("/");
}

function showAdminLogin(message) {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  state.me = null;
  state.token = "";
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  dash.hidden = true;
  gate.hidden = true;
  document.querySelector("#admin-login").hidden = false;
  const err = document.querySelector("#admin-login-error");
  err.hidden = !message;
  err.textContent = message ? translateError(message) : "";
  const submit = document.querySelector("#admin-login-submit");
  submit.disabled = false;
  submit.textContent = t("Log in");
  const passkeyButton = document.querySelector("#admin-passkey-login");
  passkeyButton.disabled = false;
  showPasskeyLogin(passkeyButton);
}

const proposalFiles = new WeakMap();
const proposalSnapshots = new WeakMap();

async function api(path, { method = "GET", body, form } = {}) {
  const headers = { Authorization: `Bearer ${state.token}` };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(path, {
    method,
    headers,
    body: payload,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    showAdminLogin(data.error || "Login required.");
    const error = new Error(data.error || "Login required.");
    error.redirect = true;
    throw error;
  }
  if (response.status === 403) {
    if (data.error === "Super admin access required.") {
      throw new Error(data.error);
    }
    goCrew();
    const error = new Error(data.error || "Not allowed.");
    error.redirect = true;
    throw error;
  }
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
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

async function uploadAttachment(companyId, file) {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch(`/api/admin/companies/${companyId}/attachments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${state.token}` },
    body,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 || response.status === 403) {
    leave();
    const error = new Error(data.error || "Not allowed.");
    error.redirect = true;
    throw error;
  }
  if (!response.ok) throw new Error(data.error || "Could not upload that file.");
  return data;
}

async function fetchAttachment(companyId, attachmentId, fallbackName) {
  const response = await fetch(`/api/admin/companies/${companyId}/attachments/${attachmentId}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  if (response.status === 401 || response.status === 403) {
    leave();
    const error = new Error("Not allowed.");
    error.redirect = true;
    throw error;
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Could not open that file.");
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get("Content-Disposition"), fallbackName),
  };
}

async function fetchWorkerDocument(workerId, documentId, fallbackName) {
  const response = await fetch(`/api/admin/employees/${workerId}/documents/${documentId}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  if (response.status === 401 || response.status === 403) {
    leave();
    const error = new Error("Not allowed.");
    error.redirect = true;
    throw error;
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || "Could not open that file.");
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

async function guard(work) {
  if (state.busy) return;
  state.busy = true;
  setError("");
  try {
    await work();
  } catch (error) {
    if (!error?.redirect) setError(error.message || "Something went wrong.");
  } finally {
    state.busy = false;
  }
}

function armTimer() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  if (state.tab !== "out") return;
  state.timer = setInterval(() => {
    if (state.tab !== "out" || state.busy) return;
    loadOut().catch((error) => {
      if (!error?.redirect) setError(error.message || "Could not refresh.");
    });
  }, REFRESH_MS);
}

function renderOut(payload, week, assignments) {
  panels.out.replaceChildren();
  const meta = el("p", "hint");
  const bits = [
    payload.scope === "mine" ? t("Mine") : t("All"),
    t("{count} clocked in", { count: payload.openCount }),
    t("Updated {time}", { time: translateClockLabel(payload.asOfCentral) }),
    t("Refreshes every 60 seconds."),
  ];
  if (payload.longCount > 0) {
    bits.splice(2, 0, t("{count} open more than 12 hours", { count: payload.longCount }));
  }
  meta.textContent = bits.join(" · ");
  const columns = el("div", "dash-columns");
  if (!payload.groups.length) {
    columns.append(el("p", "empty-copy", t("Nobody is clocked in.")));
  }
  for (const group of payload.groups) {
    const card = el("section", "card");
    card.append(el("h2", null, group.companyName));
    for (const site of group.sites) {
      const block = el("div", "site");
      block.append(el("h3", null, site.projectName));
      for (const worker of site.workers) {
        const person = el("article", worker.longShift ? "worker long-shift" : "worker");
        person.dataset.workerName = worker.name;
        person.dataset.punchId = worker.punchId;
        if (worker.longShift) person.dataset.longShift = "true";
        const heading = el("h3");
        heading.append(workerButton(worker.name, worker.employeeId));
        person.append(heading);
        const badge = overtimeBadgeLabel(worker.weeklyOvertime);
        if (badge) {
          const flag = el("p", "ot-flag", badge);
          flag.dataset.overtime = String(worker.weeklyOvertime);
          person.append(flag);
        }
        person.append(el("p", null, t("In {time}", { time: translateClockLabel(worker.clockInCentral) })));
        person.append(el("p", "hours", t("{hours} hours so far", { hours: formatHours(worker.hoursSoFar) })));
        if (worker.longShift) person.append(el("p", "shift-flag", t("Open more than 12 hours")));
        person.append(
          renderMapPreview(worker.location, {
            label: "Clock in",
            siteCheck: worker.siteCheck,
          }),
        );
        if (worker.clockInAddress) {
          person.append(el("p", "loc-line", t("Work site: {address}", { address: worker.clockInAddress })));
        }
        person.append(
          punchEditForm(
            {
              id: worker.punchId,
              clockInAt: worker.clockInAt,
              clockOutAt: null,
            },
            { openOut: true },
          ),
        );
        block.append(person);
      }
      card.append(block);
    }
    columns.append(card);
  }
  panels.out.append(meta, columns, renderMissedPunchForm(assignments), renderWeekPunches(week));
}

function renderMissedPunchForm(assignments) {
  const card = el("section", "card");
  card.append(el("h2", null, t("Add missed punch")));
  card.append(el("p", "hint", t("Use this when a worker forgot to clock in. Hours update as soon as you save.")));
  const form = el("form", "dash-form");
  form.id = "add-missed-punch";
  const worker = document.createElement("select");
  worker.name = "employeeId";
  worker.required = true;
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = t("Choose a worker");
  worker.append(blank);
  for (const person of assignments?.workers || []) {
    const option = document.createElement("option");
    option.value = person.id;
    option.textContent = person.projectName ? `${person.name} · ${person.projectName}` : person.name;
    option.dataset.projectId = person.projectId || "";
    worker.append(option);
  }
  const site = document.createElement("select");
  site.name = "projectId";
  const noSite = document.createElement("option");
  noSite.value = "";
  noSite.textContent = t("Use assigned job site");
  site.append(noSite);
  for (const project of assignments?.projects || []) {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.label || project.name;
    option.dataset.timeZone = project.timeZone || "America/Chicago";
    site.append(option);
  }
  worker.addEventListener("change", () => {
    const chosen = worker.selectedOptions[0];
    if (chosen?.dataset.projectId) site.value = chosen.dataset.projectId;
  });
  const inn = document.createElement("input");
  inn.type = "datetime-local";
  inn.name = "clockInAt";
  inn.required = true;
  const out = document.createElement("input");
  out.type = "datetime-local";
  out.name = "clockOutAt";
  out.required = true;
  const note = document.createElement("input");
  note.name = "note";
  note.maxLength = 500;
  note.placeholder = t("Optional note");
  const save = el("button", "primary-dark span-2", t("Add missed punch"));
  save.type = "submit";
  form.append(
    field(t("Worker"), worker, "span-2"),
    field(t("Job site"), site, "span-2"),
    field(t("Clock in"), inn),
    field(t("Clock out"), out),
    field(t("Note"), note, "span-2"),
    save,
  );
  card.append(form);
  return card;
}

function renderWeekPunches(week) {
  const card = el("section", "card");
  card.append(el("h2", null, t("This week's punches")));
  card.append(
    el("p", "hint", t("Week of {start} to {end}", {
      start: formatCalendar(week?.weekStart),
      end: formatCalendar(week?.weekEnding),
    })),
  );
  const employees = week?.employees || [];
  if (!employees.length) {
    card.append(el("p", "empty-copy", t("No punches for this week.")));
    return card;
  }
  for (const employee of employees) {
    const block = el("div", "site");
    block.append(el("h3", null, employee.name));
    block.append(
      el(
        "p",
        "hint",
        t("This person this week: regular {regular}, overtime {overtime}, total {total}.", {
          regular: formatHours(employee.regular),
          overtime: formatHours(employee.overtime),
          total: formatHours(employee.total),
        }),
      ),
    );
    for (const project of employee.projects || []) {
      block.append(el("p", null, project.projectName));
      const list = el("ul", "punch-log");
      for (const punch of project.punches || []) {
        const item = el("li", "punch");
        item.dataset.punchId = punch.id;
        item.append(
          el("p", "punch-when", `${formatPunchTime(punch.clockInAt, punch.timeZone)} – ${formatPunchTime(punch.clockOutAt, punch.timeZone)}`),
          el("p", "punch-hours", t("{hours} h", { hours: formatHours(punch.hours) })),
          renderMapPreview(punch.clockInLocation, { label: "In", siteCheck: punch.clockInSite }),
          renderMapPreview(punch.clockOutLocation, { label: "Out", siteCheck: punch.clockOutSite }),
        );
        if (punch.clockInAddress) {
          item.append(el("p", "loc-line", t("Work site: {address}", { address: punch.clockInAddress })));
        }
        item.append(
          punchEditForm(punch),
        );
        list.append(item);
      }
      block.append(list);
    }
    card.append(block);
  }
  return card;
}

function detailLine(label, value) {
  return el("p", "detail", `${label}: ${value || "—"}`);
}

function ownerChoices(admins, current) {
  const choices = admins.map((admin) => ({
    value: admin.id,
    label: `${admin.name} (${admin.username})`,
  }));
  if (current && !choices.some((choice) => choice.value === current.id)) {
    choices.unshift({
      value: current.id,
      label: t("{name} ({username}) inactive", { name: current.name, username: current.username }),
    });
  }
  if (!current) choices.unshift({ value: "", label: t("Choose an admin") });
  return choices;
}

function renderSite(site, companyId, payload) {
  const block = el("div", "site");
  block.dataset.siteId = site.id;
  block.dataset.siteName = site.name;
  block.append(el("h3", null, site.label || site.name));
  if (site.label && site.label !== site.name) block.append(el("p", "hint", site.name));
  block.append(el("p", "hint", site.active ? t("Active job site") : t("Inactive job site")));
  block.append(el("p", "detail", t("Owner: {owner}", { owner: ownerText(site.owner) })));
  block.append(
    el(
      "p",
      "detail",
      t("Time zone: {zone}", {
        zone: site.timeZoneLabel ? `${site.timeZone} (${site.timeZoneLabel})` : site.timeZone || "America/Chicago",
      }),
    ),
  );

  const move = el("div", "dash-pair");
  const moveSelect = selectEl(
    [{ value: "", label: t("Unassigned") }, ...pickerCompanies(payload, companyId).map((company) => ({ value: company.id, label: company.name }))],
    companyId || "",
  );
  moveSelect.className = "move-company";
  const moveButton = el("button", "primary-dark", t("Move"));
  moveButton.type = "button";
  moveButton.dataset.moveProject = site.id;
  move.append(field(t("Company"), moveSelect), moveButton);

  const owner = el("div", "dash-pair");
  const ownerSelect = selectEl(ownerChoices(payload.admins, site.owner), site.owner?.id || "");
  ownerSelect.className = "site-owner";
  const ownerButton = el("button", "ghost", t("Save owner"));
  ownerButton.type = "button";
  ownerButton.dataset.saveProjectOwner = site.id;
  owner.append(field(t("Owner"), ownerSelect), ownerButton);

  block.append(move, owner);

  const crew = el("div", "site-crew");
  crew.append(el("h3", null, t("Workers on this site")));
  const assigned = (payload.assignments?.workers || []).filter((worker) => worker.projectId === site.id);
  if (!assigned.length) crew.append(el("p", "hint", t("No workers assigned yet.")));
  for (const worker of assigned) {
    const row = el("div", "site-worker");
    const bits = [worker.name, worker.trade, worker.hourlyRate == null ? "" : `$${Number(worker.hourlyRate).toFixed(2)}`]
      .filter(Boolean)
      .join(" · ");
    row.append(el("p", null, bits));
    const edit = el("button", "ghost", t("Edit"));
    edit.type = "button";
    edit.dataset.editCompanyWorker = worker.id;
    const remove = el("button", "ghost", t("Remove"));
    remove.type = "button";
    remove.dataset.removeCompanyWorker = worker.id;
    remove.dataset.workerName = worker.name;
    row.append(edit, remove);
    crew.append(row);
  }
  block.append(crew);

  if (site.active) {
    const deactivate = el("button", "ghost", t("Deactivate"));
    deactivate.type = "button";
    deactivate.dataset.deactivateSite = site.id;
    deactivate.dataset.deactivateName = site.name;
    block.append(deactivate);
  }
  return block;
}

function renderAttachments(company) {
  const block = el("div", "attachments");
  block.append(el("h3", null, "Documents"));
  const form = el("form", "attachment-form");
  form.dataset.companyId = company.id;
  const input = document.createElement("input");
  input.type = "file";
  input.name = "file";
  input.accept = FILE_ACCEPT;
  input.required = true;
  const upload = el("button", "primary-dark", "Upload");
  upload.type = "submit";
  form.append(field("Attach a file", input), upload);
  block.append(el("p", "hint", "PDF, images, Word, or Excel. 15 MB maximum."));
  block.append(form);
  const files = company.attachments || [];
  if (files.length === 0) block.append(el("p", "hint attachment-empty", "No files yet."));
  for (const file of files) {
    const row = el("div", "attachment-row");
    row.dataset.attachmentId = file.id;
    row.append(el("p", "detail attachment-name", file.filename));
    row.append(el("p", "hint", `${file.centralTime} · ${file.uploadedBy}`));
    const actions = el("div", "attachment-actions");
    const open = el("button", "ghost", "Open");
    open.type = "button";
    open.dataset.openAttachment = file.id;
    open.dataset.companyId = company.id;
    open.dataset.filename = file.filename;
    const download = el("button", "ghost", "Download");
    download.type = "button";
    download.dataset.downloadAttachment = file.id;
    download.dataset.companyId = company.id;
    download.dataset.filename = file.filename;
    actions.append(open, download);
    row.append(actions);
    block.append(row);
  }
  return block;
}

function proposalUploadControls(form, { onlyFilled = false, uploadId, fileId } = {}) {
  const uploadRow = el("div", "proposal-actions span-2");
  const upload = el("button", "primary-dark", t("Upload proposal"));
  upload.type = "button";
  if (uploadId) upload.id = uploadId;
  const removeProposal = el("button", "ghost", t("Remove proposal"));
  removeProposal.type = "button";
  removeProposal.hidden = true;
  const file = document.createElement("input");
  file.type = "file";
  if (fileId) file.id = fileId;
  file.className = "proposal-file";
  file.accept = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  file.tabIndex = -1;
  file.setAttribute("aria-hidden", "true");
  uploadRow.append(upload, removeProposal, file);
  upload.addEventListener("click", () => file.click());
  file.addEventListener("change", () => {
    const chosen = file.files && file.files[0];
    file.value = "";
    if (!chosen) return;
    guard(async () => {
      upload.disabled = true;
      const label = upload.textContent;
      upload.textContent = t("Reading proposal…");
      try {
        const body = new FormData();
        body.append("proposal", chosen, chosen.name);
        const result = await api("/api/admin/proposals/extract", { method: "POST", form: body });
        if (!proposalSnapshots.has(form)) proposalSnapshots.set(form, captureCompanyFields(form));
        const applied = applyProposal(form, result);
        proposalFiles.set(form, chosen);
        removeProposal.hidden = false;
        const filled = t("Filled in from {filename}. Review the highlighted fields, then press Save.", {
          filename: result.filename,
        });
        const skipped = skippedProposalText(applied.skipped);
        if (!result.textFound) {
          setStatus(
            onlyFilled
              ? t("No text found in this proposal. Nothing was changed.")
              : t("No text found in this proposal. The fields were left blank."),
          );
        } else if (applied.wrote > 0) {
          setStatus(skipped ? `${filled} ${skipped}` : filled);
        } else if (skipped) {
          setStatus(skipped);
        } else if (onlyFilled) {
          setStatus(t("No company fields were found in this proposal. Nothing was changed."));
        } else {
          setStatus(t("No company fields were found in this proposal. The fields were left blank."));
        }
      } finally {
        upload.disabled = false;
        upload.textContent = label;
      }
    });
  });
  removeProposal.addEventListener("click", () => {
    proposalFiles.delete(form);
    removeProposal.hidden = true;
    const saved = proposalSnapshots.get(form);
    if (saved) restoreCompanyFields(form, saved);
    proposalSnapshots.delete(form);
    setStatus(t("Proposal removed. Nothing was saved."));
  });
  return uploadRow;
}

function renderProposals(company) {
  const block = el("div", "attachments");
  block.append(el("h3", null, t("Proposals")));
  const files = company.proposals || [];
  if (files.length === 0) block.append(el("p", "hint", t("No proposals yet.")));
  for (const file of files) {
    const row = el("div", "attachment-row");
    row.dataset.proposalId = file.id;
    row.append(el("p", "detail attachment-name", file.filename));
    row.append(el("p", "hint", file.centralTime));
    const actions = el("div", "attachment-actions");
    const open = el("button", "ghost", t("Open proposal"));
    open.type = "button";
    open.dataset.openProposal = file.id;
    open.dataset.companyId = company.id;
    open.dataset.proposalName = file.filename;
    const download = el("button", "ghost", t("Download proposal"));
    download.type = "button";
    download.dataset.downloadProposal = file.id;
    download.dataset.companyId = company.id;
    download.dataset.proposalName = file.filename;
    actions.append(open, download);
    const remove = el("button", "ghost", t("Remove proposal"));
    remove.type = "button";
    remove.dataset.removeProposal = file.id;
    remove.dataset.proposalName = file.filename;
    row.append(actions, remove);
    block.append(row);
  }
  return block;
}

function companyWorkers(company, payload) {
  const siteIds = new Set((company.sites || []).map((site) => site.id));
  return (payload.assignments?.workers || []).filter(
    (worker) => worker.companyId === company.id || siteIds.has(worker.projectId),
  );
}

function renderCompanyCrew(company, payload) {
  const block = el("section", "company-crew");
  block.append(el("h3", null, t("Assigned crew")));
  const crew = companyWorkers(company, payload);
  if (!crew.length) block.append(el("p", "hint", t("No workers assigned yet.")));
  const list = el("ul", "trade-workers company-crew-list");
  for (const worker of crew) {
    const site = (company.sites || []).find((item) => item.id === worker.projectId);
    const extra = el("span", "hint");
    extra.textContent = [
      worker.trade || t("No trade"),
      site ? site.label || site.name : t("No job site"),
      canEditRates() ? (worker.hourlyRate == null ? t("No pay rate") : `$${Number(worker.hourlyRate).toFixed(2)}`) : "",
    ].filter(Boolean).join(" · ");
    const row = workerRow(worker, null, extra);
    row.dataset.companyId = company.id;
    const actions = el("div", "company-crew-row");
    const edit = el("button", "ghost", t("Edit"));
    edit.type = "button";
    edit.dataset.editCompanyWorker = worker.id;
    const remove = el("button", "ghost", t("Remove"));
    remove.type = "button";
    remove.dataset.removeCompanyWorker = worker.id;
    remove.dataset.workerName = worker.name;
    actions.append(edit, remove);
    row.append(actions);
    list.append(row);
  }
  if (crew.length) block.append(list);

  const form = el("form", "dash-form add-company-worker");
  form.dataset.companyId = company.id;
  form.append(el("h3", "span-2", t("Add employee from roster")));
  const workerSelect = document.createElement("select");
  workerSelect.name = "workerId";
  workerSelect.required = true;
  const blank = document.createElement("option");
  blank.value = "";
  blank.textContent = t("Choose a worker");
  workerSelect.append(blank);
  for (const worker of payload.assignments?.workers || []) {
    const option = document.createElement("option");
    option.value = worker.id;
    option.textContent = worker.trade ? `${worker.name} · ${worker.trade}` : worker.name;
    option.dataset.trade = worker.trade || "";
    option.dataset.rate = worker.hourlyRate == null ? "" : String(worker.hourlyRate);
    option.dataset.projectId = worker.projectId || "";
    workerSelect.append(option);
  }
  const tradeWrap = tradePicker();
  const siteSelect = document.createElement("select");
  siteSelect.name = "projectId";
  const noSite = document.createElement("option");
  noSite.value = "";
  noSite.textContent = t("Choose a job site");
  siteSelect.append(noSite);
  for (const site of company.sites || []) {
    if (!site.active) continue;
    const option = document.createElement("option");
    option.value = site.id;
    option.textContent = site.label || site.name;
    siteSelect.append(option);
  }
  const rate = document.createElement("input");
  rate.name = "hourlyRate";
  rate.type = "number";
  rate.min = "0.01";
  rate.max = "500";
  rate.step = "0.01";
  rate.inputMode = "decimal";
  workerSelect.addEventListener("change", () => {
    const chosen = workerSelect.selectedOptions[0];
    applyTradeValue(
      tradeWrap.querySelector("[name=trade]"),
      tradeWrap.querySelector("[name=tradeOther]"),
      tradeWrap.querySelector(".trade-other"),
      chosen?.dataset.trade || "",
    );
    rate.value = chosen?.dataset.rate || "";
    if (chosen?.dataset.projectId && [...siteSelect.options].some((option) => option.value === chosen.dataset.projectId)) {
      siteSelect.value = chosen.dataset.projectId;
    }
  });
  const save = el("button", "primary-dark span-2", t("Add to company / Save"));
  save.type = "submit";
  form.append(
    field(t("Employee"), workerSelect, "span-2"),
    field(t("Profession / Trade"), tradeWrap, "span-2"),
    field(t("Site"), siteSelect),
  );
  if (canEditRates()) form.append(field(t("Pay rate"), rate));
  form.append(save);
  block.append(form);
  return block;
}

function renderCompanyCard(company, payload) {
  const card = el("article", "card company-card");
  card.dataset.companyId = company.id;
  card.dataset.companyName = company.name;

  const view = el("div", "company-view");
  view.append(el("h2", null, company.name));
  const badge = el("p", company.active ? "badge" : "badge off", company.active ? t("Active") : t("Inactive"));
  view.append(badge);
  if (company.archived) view.append(el("p", "badge off", t("Archived")));
  view.append(detailLine(t("Contact"), company.contactName));
  view.append(detailLine(t("Phone"), company.phone));
  view.append(detailLine(t("Email"), company.email));
  view.append(detailLine(t("City"), company.city));
  view.append(detailLine(t("Address"), company.address));
  view.append(detailLine(t("Site latitude"), company.siteLat == null ? "" : String(company.siteLat)));
  view.append(detailLine(t("Site longitude"), company.siteLng == null ? "" : String(company.siteLng)));
  view.append(
    detailLine(
      t("Geofence radius (feet)"),
      company.geofenceRadiusFt == null ? "" : String(company.geofenceRadiusFt),
    ),
  );
  view.append(detailLine(t("Owner"), ownerText(company.owner)));
  if (company.overtimeTerms) view.append(detailLine(t("Overtime terms"), company.overtimeTerms));
  if (company.billRates?.length) {
    view.append(el("h3", null, t("Bill rates")));
    const rates = el("ul", "proposal-saved-rates");
    for (const rate of company.billRates) {
      rates.append(el("li", null, `${rate.trade}: $${Number(rate.rate).toFixed(2)}`));
    }
    view.append(rates);
  }
  view.append(renderProposals(company));
  const edit = el("button", "ghost edit-button", t("Edit"));
  edit.type = "button";
  edit.dataset.edit = "1";
  view.append(edit);

  const ownerPair = el("div", "dash-pair");
  const ownerSelect = selectEl(ownerChoices(payload.admins, company.owner), company.owner.id);
  ownerSelect.className = "company-owner";
  const ownerButton = el("button", "ghost", t("Save owner"));
  ownerButton.type = "button";
  ownerButton.dataset.saveCompanyOwner = company.id;
  ownerPair.append(field(t("Change owner"), ownerSelect), ownerButton);
  view.append(ownerPair, renderPortal(company), renderForemen(company), renderAttachments(company));

  view.append(renderCompanyCrew(company, payload));
  if (company.sites.length === 0) view.append(el("p", "hint", t("No job sites yet.")));
  for (const site of company.sites) view.append(renderSite(site, company.id, payload));
  const siteForm = el("form", "dash-form add-site-form");
  siteForm.dataset.companyId = company.id;
  const siteName = document.createElement("input");
  siteName.name = "name";
  siteName.maxLength = 80;
  siteName.autocomplete = "off";
  siteName.required = true;
  const addSite = el("button", "primary-dark", t("Add site / project"));
  addSite.type = "submit";
  siteForm.append(el("h3", "span-2", t("Add site / project")), field(t("Site name or address"), siteName, "span-2"), addSite);
  view.append(siteForm);
  view.append(renderCompanyFooter(company, payload));

  const form = el("form", "company-edit dash-form");
  form.hidden = true;
  form.dataset.editCompany = company.id;
  const name = document.createElement("input");
  name.name = "name";
  name.required = true;
  name.maxLength = 80;
  name.value = company.name;
  name.autocomplete = "off";
  const contact = document.createElement("input");
  contact.name = "contactName";
  contact.maxLength = 80;
  contact.value = company.contactName;
  contact.autocomplete = "off";
  const phone = document.createElement("input");
  phone.name = "phone";
  phone.maxLength = 40;
  phone.value = company.phone;
  phone.inputMode = "tel";
  phone.autocomplete = "off";
  const email = document.createElement("input");
  email.name = "email";
  email.maxLength = 120;
  email.value = company.email || "";
  email.inputMode = "email";
  email.autocomplete = "off";
  const city = document.createElement("input");
  city.name = "city";
  city.maxLength = 80;
  city.value = company.city;
  city.autocomplete = "off";
  const address = document.createElement("input");
  address.name = "address";
  address.maxLength = 200;
  address.value = company.address;
  address.autocomplete = "off";
  const siteLat = document.createElement("input");
  siteLat.name = "siteLat";
  siteLat.inputMode = "decimal";
  siteLat.autocomplete = "off";
  siteLat.value = company.siteLat == null ? "" : String(company.siteLat);
  const siteLng = document.createElement("input");
  siteLng.name = "siteLng";
  siteLng.inputMode = "decimal";
  siteLng.autocomplete = "off";
  siteLng.value = company.siteLng == null ? "" : String(company.siteLng);
  const radius = document.createElement("input");
  radius.name = "geofenceRadiusFt";
  radius.inputMode = "numeric";
  radius.autocomplete = "off";
  radius.value = company.geofenceRadiusFt == null ? "" : String(company.geofenceRadiusFt);
  radius.placeholder = "500";
  const findCoords = el("button", "ghost span-2", t("Find coordinates from address"));
  findCoords.type = "button";
  findCoords.dataset.findCoords = "1";
  const active = selectEl(
    [
      { value: "yes", label: t("Active") },
      { value: "no", label: t("Inactive") },
    ],
    company.active ? "yes" : "no",
  );
  active.name = "active";
  form.append(
    proposalUploadControls(form, { onlyFilled: true }),
    el("p", "hint span-2", t("PDF or Word, up to 15 MB. Nothing is saved until you press Save.")),
    field(t("Company name"), name, "span-2"),
    field(t("Contact name"), contact),
    field(t("Phone"), phone),
    field(t("Email"), email),
    field(t("City"), city),
    field(t("Address"), address),
    field(t("Site latitude"), siteLat),
    field(t("Site longitude"), siteLng),
    field(t("Geofence radius (feet)"), radius),
    findCoords,
    field(t("Active"), active),
  );
  const overtime = canEditRates()
    ? appendBillRateEditor(form, company.billRates)
    : appendOvertimeOnly(form);
  overtime.value = company.overtimeTerms || "";
  const actions = el("div", "dash-actions span-2");
  const save = el("button", "primary-dark", t("Save changes"));
  save.type = "submit";
  const cancel = el("button", "ghost", t("Cancel"));
  cancel.type = "button";
  cancel.dataset.cancelEdit = "1";
  actions.append(save, cancel);
  form.append(actions);

  card.append(view, form);
  return card;
}

function companyDeleteCounts(company, payload) {
  return {
    sites: (company.sites || []).length,
    crew: companyWorkers(company, payload).length,
    foremen: (company.foremen || []).length + (company.inactiveForemen || []).length,
    files: (company.attachments || []).length + (company.proposals || []).length,
    login: company.portalUsername ? 1 : 0,
  };
}

function renderCompanyFooter(company, payload) {
  const footer = el("section", "company-card-footer");
  footer.append(company.archived ? renderCompanyUnarchive(company) : renderCompanyArchive(company));
  footer.append(renderCompanyDelete(company, payload));
  return footer;
}

function renderCompanyArchive(company) {
  const block = el("section", "company-archive");
  block.append(el("h3", null, t("Archive company")));
  block.append(el("p", "hint", t("This hides the company and turns off partner login. Records stay.")));
  const pending = state.pendingCompanyArchive;
  if (!pending || pending.id !== company.id) {
    const button = el("button", "ghost", t("Archive"));
    button.type = "button";
    button.dataset.archiveCompany = company.id;
    button.dataset.companyName = company.name;
    block.append(button);
    return block;
  }
  const box = el("div", "banner company-archive-box");
  box.id = "company-archive-confirm";
  box.setAttribute("role", "alert");
  box.append(el("p", null, t("Archive {name}?", { name: company.name })));
  box.append(el("p", "hint", t("Partner login and foreman login will stop until you unarchive. Timesheets, invoices, crew, sites, and documents stay.")));
  const row = el("div", "button-row");
  const confirm = el("button", "primary-dark", t("Confirm"));
  confirm.type = "button";
  confirm.dataset.confirmCompanyArchive = company.id;
  confirm.dataset.companyName = company.name;
  const cancel = el("button", "ghost", t("Cancel"));
  cancel.type = "button";
  cancel.dataset.cancelCompanyArchive = "1";
  row.append(confirm, cancel);
  box.append(row);
  block.append(box);
  return block;
}

function renderCompanyUnarchive(company) {
  const block = el("section", "company-archive");
  block.append(el("h3", null, t("Unarchive company")));
  block.append(el("p", "hint", t("This puts the company back on the Companies list and turns partner login on again.")));
  const button = el("button", "primary-dark", t("Unarchive"));
  button.type = "button";
  button.dataset.unarchiveCompany = company.id;
  button.dataset.companyName = company.name;
  block.append(button);
  return block;
}

function renderCompanyDelete(company, payload) {
  const block = el("section", "company-delete");
  block.append(el("h3", null, t("Delete company")));
  block.append(el("p", "hint", t("This permanently removes the company from the site.")));
  const pending = state.pendingCompanyDelete;
  if (!pending || pending.id !== company.id) {
    const button = el("button", "primary-red", t("Delete company"));
    button.type = "button";
    button.dataset.deleteCompany = company.id;
    button.dataset.companyName = company.name;
    block.append(button);
    return block;
  }
  const counts = companyDeleteCounts(company, payload);
  const box = el("div", "banner failure company-delete-box");
  box.setAttribute("role", "alert");
  if (pending.step === 1) {
    box.id = "company-delete-step1";
    box.append(el("p", null, t("Permanently delete {name}?", { name: company.name })));
    box.append(
      el(
        "p",
        null,
        t("This removes the company from the site. Partner login and foremen are removed. Job sites with no hours are deleted. Job sites with hours stay as unassigned. Workers stay on the roster. Hours and timesheets stay."),
      ),
    );
    box.append(
      el(
        "p",
        "hint",
        t("This company has {sites} job sites, {crew} assigned workers, {foremen} foremen, {login} partner login, and {files} files.", counts),
      ),
    );
    const row = el("div", "button-row");
    const confirm = el("button", "primary-dark", t("Confirm"));
    confirm.type = "button";
    confirm.dataset.confirmCompanyDelete = company.id;
    const cancel = el("button", "ghost", t("Cancel"));
    cancel.type = "button";
    cancel.dataset.cancelCompanyDelete = "1";
    row.append(confirm, cancel);
    box.append(row);
  } else {
    box.id = "company-delete-step2";
    box.append(el("p", null, t("Last chance: permanently delete {name}? This cannot be undone.", { name: company.name })));
    const row = el("div", "button-row");
    const wipe = el("button", "primary-dark", t("Permanently delete"));
    wipe.type = "button";
    wipe.dataset.permanentDeleteCompany = company.id;
    wipe.dataset.companyName = company.name;
    const cancel = el("button", "ghost", t("Cancel"));
    cancel.type = "button";
    cancel.dataset.cancelCompanyDelete = "1";
    row.append(wipe, cancel);
    box.append(row);
  }
  block.append(box);
  return block;
}

function renderPortal(company) {
  const block = el("div", "site");
  block.append(el("h3", null, t("Company login")));
  block.append(
    el(
      "p",
      "hint",
      t("This company PIN can sign in and view the queue. Add each foreman below so he can approve or flag with his own PIN."),
    ),
  );
  const username = document.createElement("input");
  username.className = "portal-username";
  username.maxLength = 40;
  username.autocomplete = "off";
  username.value = company.portalUsername || "";
  const portalPin = pinBox({
    className: "portal-pin",
    prefill: !company.portalActive,
    placeholder: company.portalActive ? t("New PIN") : "",
  });
  const pin = portalPin.input;
  const active = selectEl(
    [
      { value: "yes", label: t("On") },
      { value: "no", label: t("Off") },
    ],
    company.portalActive || !company.portalUsername ? "yes" : "no",
  );
  active.className = "portal-active";
  const button = el("button", "primary-dark", t("Save login"));
  button.type = "button";
  button.dataset.savePortal = company.id;
  const pair = el("div", "dash-pair");
  pair.append(field(t("Username"), username), field(t("PIN"), portalPin.wrap), field(t("Login"), active), button);
  block.append(pair);
  if (company.portalActive) {
    const show = el("button", "ghost", t("Show PIN"));
    show.type = "button";
    show.dataset.showCompanyPin = company.id;
    const revealed = el("p", "pin-reveal");
    revealed.hidden = true;
    block.append(show, revealed);
  }
  return block;
}

function renderForemen(company) {
  const block = el("div", "site");
  block.append(el("h3", null, t("Foremen")));
  block.append(
    el(
      "p",
      "hint",
      t("Add each foreman with his name and PIN. He signs in on the approval page with this company's username, his name, and his PIN."),
    ),
  );
  const foremen = company.foremen || [];
  if (!foremen.length) block.append(el("p", "hint", t("No foremen yet.")));
  for (const foreman of foremen) {
    const row = el("div", "dash-pair foreman-row");
    row.append(el("p", null, foreman.name));
    const show = el("button", "ghost", t("Show PIN"));
    show.type = "button";
    show.dataset.showForemanPin = foreman.id;
    show.dataset.foremanName = foreman.name;
    const remove = el("button", "ghost", t("Remove"));
    remove.type = "button";
    remove.dataset.removeForeman = foreman.id;
    remove.dataset.foremanName = foreman.name;
    row.append(show, remove);
    const revealed = el("p", "pin-reveal");
    revealed.hidden = true;
    const reset = pinBox({ className: "foreman-reset-pin", placeholder: t("New PIN") });
    const save = el("button", "primary-dark", t("Save PIN"));
    save.type = "button";
    save.dataset.saveForemanPin = foreman.id;
    save.dataset.foremanName = foreman.name;
    const resetRow = el("div", "dash-pair");
    resetRow.append(field(t("New PIN"), reset.wrap), save);
    block.append(row, revealed, resetRow);
  }
  const inactive = company.inactiveForemen || [];
  if (inactive.length) {
    block.append(el("p", "hint", t("Removed foremen")));
    for (const foreman of inactive) {
      const row = el("div", "dash-pair foreman-row");
      row.append(el("p", null, foreman.name));
      const revive = el("button", "ghost", t("Reactivate"));
      revive.type = "button";
      revive.dataset.reactivateForeman = foreman.id;
      revive.dataset.foremanName = foreman.name;
      row.append(revive);
      block.append(row);
    }
  }
  const name = document.createElement("input");
  name.className = "foreman-name-input";
  name.maxLength = 80;
  name.autocomplete = "off";
  const foremanPin = pinBox({ className: "foreman-pin", prefill: true });
  const add = el("button", "primary-dark", t("Add foreman"));
  add.type = "button";
  add.dataset.addForeman = company.id;
  const pair = el("div", "dash-pair");
  pair.append(field(t("Name"), name), field(t("PIN"), foremanPin.wrap), add);
  block.append(pair);
  return block;
}

function renderAssignments(assignments) {
  const card = el("section", "card span-2");
  card.id = "crew-assignment";
  card.append(el("h2", null, t("Crew assignment")));
  card.append(el("p", "hint", t("Each worker has one project and one foreman.")));
  if (!assignments.workers.length) {
    card.append(el("p", "empty-copy", t("No workers yet.")));
    return card;
  }
  for (const worker of assignments.workers) {
    const block = el("div", "site");
    block.dataset.workerId = worker.id;
    block.dataset.workerName = worker.name;
    block.append(el("h3", null, `${worker.name} (${worker.username})`));
    const badge = overtimeBadgeLabel(worker.weeklyOvertime);
    if (badge) {
      const flag = el("p", "ot-flag", badge);
      flag.dataset.overtime = String(worker.weeklyOvertime);
      block.append(flag);
    }
    const choices = assignments.projects.map((project) => ({ value: project.id, label: project.label || project.name }));
    if (worker.projectId && !choices.some((choice) => choice.value === worker.projectId)) {
      choices.unshift({
        value: worker.projectId,
        label: worker.projectName ? t("{name} (inactive)", { name: worker.projectName }) : t("Inactive project"),
      });
    }
    const projectSelect = selectEl([{ value: "", label: t("No project") }, ...choices], worker.projectId || "");
    projectSelect.className = "assign-project";
    const foreman = document.createElement("input");
    foreman.className = "assign-foreman";
    foreman.type = "text";
    foreman.maxLength = 80;
    foreman.value = worker.foreman || "";
    foreman.autocomplete = "off";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "assign-in-house";
    box.checked = Boolean(worker.inHouseForeman);
    const boxLabel = el("label");
    boxLabel.append(box, ` ${t("Airmazterz foreman")}`);
    const button = el("button", "primary-dark", t("Save"));
    button.type = "button";
    button.dataset.saveAssignment = worker.id;
    const pair = el("div", "dash-pair");
    pair.append(field(t("Project"), projectSelect), field(t("Foreman"), foreman), boxLabel, button);
    const rate = document.createElement("input");
    rate.className = "assign-rate";
    rate.type = "number";
    rate.inputMode = "decimal";
    rate.min = "0.01";
    rate.max = "500";
    rate.step = "0.01";
    rate.autocomplete = "off";
    rate.value = worker.hourlyRate == null ? "" : String(worker.hourlyRate);
    rate.dataset.saved = worker.hourlyRate == null ? "" : String(worker.hourlyRate);
    const rateStatus = el("span", "hint assign-rate-status", "");
    block.append(pair);
    if (canEditRates()) {
      const ratePair = el("div", "dash-pair");
      ratePair.append(field(t("Hourly rate"), rate), rateStatus);
      rate.addEventListener("input", () => scheduleRateSave(block));
      rate.addEventListener("blur", () => {
        clearTimeout(rateTimers.get(block.dataset.workerId));
        saveRate(block, rateEpoch.get(block.dataset.workerId));
      });
      block.append(ratePair);
    }
    card.append(block);
  }
  return card;
}

const rateTimers = new Map();
const rateEpoch = new Map();
const rateSaving = new Map();

function rateAmount(raw) {
  if (!raw) return null;
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 500) return undefined;
  return Math.round(amount * 100) / 100;
}

function showRateStatus(block, text, error) {
  const status = block.querySelector(".assign-rate-status");
  status.textContent = text;
  status.className = error ? "form-error assign-rate-status" : "hint assign-rate-status";
}

function scheduleRateSave(block) {
  const id = block.dataset.workerId;
  const epoch = (rateEpoch.get(id) || 0) + 1;
  rateEpoch.set(id, epoch);
  clearTimeout(rateTimers.get(id));
  rateTimers.set(id, setTimeout(() => saveRate(block, epoch), 1000));
}

async function saveRate(block, epoch) {
  const id = block.dataset.workerId;
  if (epoch == null || rateEpoch.get(id) !== epoch || rateSaving.get(id) === epoch) return;
  const input = block.querySelector(".assign-rate");
  const amount = rateAmount(input.value.trim());
  if (amount === null) {
    showRateStatus(block, input.dataset.saved ? t("Enter an hourly rate greater than 0 and at most 500.") : "", Boolean(input.dataset.saved));
    return;
  }
  if (amount === undefined) {
    showRateStatus(block, t("Enter an hourly rate greater than 0 and at most 500."), true);
    return;
  }
  const saved = input.dataset.saved === "" ? null : Number(input.dataset.saved);
  if (saved != null && amount === saved) {
    showRateStatus(block, t("Saved"), false);
    return;
  }
  rateSaving.set(id, epoch);
  showRateStatus(block, t("Saving..."), false);
  try {
    const data = await api(`/api/admin/employees/${id}/pay-rate`, {
      method: "POST",
      body: { hourlyRate: amount },
    });
    if (rateEpoch.get(id) !== epoch) return;
    input.dataset.saved = String(data.hourlyRate);
    showRateStatus(block, t("Saved"), false);
  } catch (error) {
    if (rateEpoch.get(id) !== epoch) return;
    if (!error?.redirect) showRateStatus(block, translateError(error.message || "Enter an hourly rate greater than 0 and at most 500."), true);
  } finally {
    if (rateSaving.get(id) === epoch) rateSaving.delete(id);
  }
}

function pickerCompanies(payload, currentId) {
  return (payload.allCompanies || []).filter((company) => !company.archived || company.id === currentId);
}

function setCompanyList(archived) {
  state.companyArchived = Boolean(archived);
  state.companyTab = null;
  state.pendingCompanyDelete = null;
  state.pendingCompanyArchive = null;
  document.querySelector("#company-list-open").setAttribute("aria-pressed", archived ? "false" : "true");
  document.querySelector("#company-list-archived").setAttribute("aria-pressed", archived ? "true" : "false");
}

function renderCompanies(payload, assignments) {
  panels.companies.replaceChildren();
  payload.assignments = assignments;
  const intro = el(
    "p",
    "hint",
    state.companyArchived
      ? t("Archived companies. Unarchive puts a company back on the main list.")
      : payload.scope === "mine"
        ? t("Mine · companies and job sites you own.")
        : t("All · every company and job site."),
  );
  const columns = el("div", "dash-columns");
  if (state.companyArchived) {
    if (payload.companies.length === 0) {
      columns.append(el("p", "empty-copy", t("No archived companies.")));
    } else {
      const tabs = el("div", "company-tabs");
      tabs.setAttribute("role", "tablist");
      tabs.setAttribute("aria-label", t("Archived"));
      if (!payload.companies.some((company) => company.id === state.companyTab)) {
        state.companyTab = payload.companies[0].id;
      }
      for (const company of payload.companies) {
        const tab = el("button", null, company.name);
        tab.type = "button";
        tab.dataset.companyTab = company.id;
        tab.setAttribute("aria-selected", company.id === state.companyTab ? "true" : "false");
        tabs.append(tab);
      }
      columns.append(tabs);
      const selected = payload.companies.find((company) => company.id === state.companyTab) || payload.companies[0];
      columns.append(renderCompanyCard(selected, payload));
    }
    panels.companies.append(intro, columns);
    return;
  }
  const createCard = el("section", "card span-2");
  createCard.id = "add-company-card";
  createCard.append(el("h2", null, t("Add company")));
  createCard.append(el("p", "hint", t("Company name is required. Leave any other field blank if you do not have it yet.")));
  const form = el("form", "dash-form");
  form.id = "create-company";
  const uploadRow = proposalUploadControls(form, {
    uploadId: "upload-proposal",
    fileId: "proposal-file",
  });
  const note = el(
    "p",
    "hint span-2",
    t("PDF or Word, up to 15 MB. Nothing is saved until you press Save."),
  );
  const name = document.createElement("input");
  name.name = "name";
  name.required = true;
  name.maxLength = 80;
  name.autocomplete = "off";
  const contact = document.createElement("input");
  contact.name = "contactName";
  contact.maxLength = 80;
  contact.autocomplete = "off";
  const phone = document.createElement("input");
  phone.name = "phone";
  phone.maxLength = 40;
  phone.inputMode = "tel";
  phone.autocomplete = "off";
  const email = document.createElement("input");
  email.name = "email";
  email.maxLength = 120;
  email.inputMode = "email";
  email.autocomplete = "off";
  const city = document.createElement("input");
  city.name = "city";
  city.maxLength = 80;
  city.autocomplete = "off";
  const address = document.createElement("input");
  address.name = "address";
  address.maxLength = 200;
  address.autocomplete = "off";
  const siteLat = document.createElement("input");
  siteLat.name = "siteLat";
  siteLat.inputMode = "decimal";
  siteLat.autocomplete = "off";
  const siteLng = document.createElement("input");
  siteLng.name = "siteLng";
  siteLng.inputMode = "decimal";
  siteLng.autocomplete = "off";
  const radius = document.createElement("input");
  radius.name = "geofenceRadiusFt";
  radius.inputMode = "numeric";
  radius.autocomplete = "off";
  radius.placeholder = "500";
  const findCoords = el("button", "ghost span-2", t("Find coordinates from address"));
  findCoords.type = "button";
  findCoords.dataset.findCoords = "1";
  const owner = selectEl(ownerChoices(payload.admins, null).filter((choice) => choice.value), state.me.id);
  owner.name = "ownerId";
  owner.required = true;
  const active = selectEl(
    [
      { value: "yes", label: t("Active") },
      { value: "no", label: t("Inactive") },
    ],
    "yes",
  );
  active.name = "active";
  const submit = el("button", "primary-dark span-2", t("Add company"));
  submit.type = "submit";
  submit.id = "save-company";
  form.append(
    uploadRow,
    note,
    field(t("Company name"), name, "span-2"),
    field(t("Contact name"), contact),
    field(t("Phone"), phone),
    field(t("Email"), email),
    field(t("City"), city),
    field(t("Address"), address),
    field(t("Site latitude"), siteLat),
    field(t("Site longitude"), siteLng),
    field(t("Geofence radius (feet)"), radius),
    findCoords,
    field(t("Owner"), owner),
    field(t("Active"), active),
  );
  if (canEditRates()) appendBillRateEditor(form, []);
  else appendOvertimeOnly(form);
  form.append(submit);
  createCard.append(form);
  columns.append(createCard);

  if (payload.companies.length === 0 && payload.unassigned.length === 0) {
    columns.append(el("p", "empty-copy", payload.scope === "mine" ? t("No companies in Mine.") : t("No companies yet.")));
  }
  if (payload.companies.length) {
    const tabs = el("div", "company-tabs");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", t("Companies"));
    if (!payload.companies.some((company) => company.id === state.companyTab)) {
      state.companyTab = payload.companies[0].id;
    }
    for (const company of payload.companies) {
      const tab = el("button", null, company.name);
      tab.type = "button";
      tab.dataset.companyTab = company.id;
      tab.setAttribute("aria-selected", company.id === state.companyTab ? "true" : "false");
      tabs.append(tab);
    }
    columns.append(tabs);
    const selected = payload.companies.find((company) => company.id === state.companyTab) || payload.companies[0];
    columns.append(renderCompanyCard(selected, payload));
  }

  if (payload.unassigned.length) {
    const loose = el("section", "card");
    loose.dataset.companyName = "Unassigned";
    loose.append(el("h2", null, t("Unassigned")));
    loose.append(el("p", "hint", t("Job sites with no company. Existing projects stay here until you assign them.")));
    for (const site of payload.unassigned) loose.append(renderSite(site, "", payload));
    columns.append(loose);
  }
  panels.companies.append(intro, columns);
  if (state.companyOpenWorker) {
    const row = panels.companies.querySelector(
      `.worker-row[data-worker-id="${CSS.escape(state.companyOpenWorker.workerId)}"]`,
    );
    if (row) {
      setRowOpen(row, true);
      loadCompanyWorkerDrop(row).catch((error) => {
        if (!error?.redirect) setError(error.message || "Something went wrong.");
      });
    } else {
      state.companyOpenWorker = null;
    }
  }
}

function statusLabel(active) {
  return active ? "Active" : "Deactivated";
}

function statusCell(worker) {
  const cell = document.createElement("td");
  cell.append(document.createTextNode(statusLabel(worker.active)));
  cell.append(document.createElement("br"));
  const button = el("button", "ghost", worker.active ? t("Deactivate") : t("Reactivate"));
  button.type = "button";
  button.dataset.workerName = worker.name;
  if (worker.active) button.dataset.deactivateWorker = worker.id;
  else button.dataset.reactivateWorker = worker.id;
  cell.append(button);
  if (worker.active) {
    cell.append(document.createElement("br"));
    const show = el("button", "ghost", t("Show PIN"));
    show.type = "button";
    show.dataset.showWorkerPin = worker.id;
    cell.append(show);
    const revealed = el("p", "pin-reveal");
    revealed.hidden = true;
    cell.append(revealed);
  }
  return cell;
}

const RETURN_LABELS = {
  out: "Out now",
  companies: "Companies",
  roster: "Roster",
  activity: "Activity Log",
  password: "Password",
  week: "week review",
};

function assignmentCell(worker) {
  const cell = document.createElement("td");
  cell.textContent = worker.companyName || "—";
  if (worker.siteLabel) cell.append(el("div", "hint", worker.siteLabel));
  return cell;
}

function workerButton(name, id) {
  const open = el("button", "text-button", name);
  open.type = "button";
  open.dataset.openWorker = id;
  return open;
}

function activityWorkerId(entry) {
  if (entry?.targetType !== "employee" || !entry.targetId) return null;
  const role = entry.after?.role || entry.before?.role;
  if (isOfficeAdmin(role)) return null;
  if (role === "employee" || entry.action === "employee.note" || entry.action === "employee.document") {
    return entry.targetId;
  }
  return null;
}

function rosterWorkers(payload) {
  const query = state.rosterQuery.trim().toLowerCase();
  return (payload?.workers || []).filter((worker) => {
    if (query) {
      const hay = `${worker.name || ""} ${worker.trade || ""} ${worker.companyName || ""}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (state.rosterStatus === "active" && !worker.active) return false;
    if (state.rosterStatus === "deactivated" && worker.active) return false;
    if (state.rosterCompany && worker.companyId !== state.rosterCompany) return false;
    return true;
  });
}

function renderRoster(payload) {
  state.rosterPayload = payload;
  if (state.rosterView === "add") {
    renderAddEmployee(payload);
    return;
  }
  renderRosterList(payload);
}

function renderRosterList(payload) {
  state.rosterView = "list";
  panels.roster.replaceChildren();
  const header = el("div", "roster-head");
  const copy = el("div");
  copy.append(el("h2", null, t("Roster")));
  copy.append(el("p", "hint", t("Every worker. Pay rate is the latest rate effective today or earlier.")));
  const add = el("button", "primary-dark", t("+ Add employee"));
  add.type = "button";
  add.id = "roster-add";
  header.append(copy, add);

  const filters = el("div", "roster-filters");
  const search = document.createElement("input");
  search.id = "roster-search";
  search.type = "search";
  search.placeholder = t("Search by name, trade, or company…");
  search.value = state.rosterQuery;
  search.setAttribute("aria-label", t("Search by name, trade, or company…"));
  const status = selectEl(
    [
      { value: "all", label: t("All statuses") },
      { value: "active", label: t("Active") },
      { value: "deactivated", label: t("Deactivated") },
    ],
    state.rosterStatus,
  );
  status.id = "roster-status";
  status.setAttribute("aria-label", t("Status"));
  const companies = [{ value: "", label: t("All companies") }].concat(
    (payload.companies || []).map((company) => ({
      value: company.id,
      label: company.archived
        ? `${company.name} (${t("Archived")})`
        : company.active
          ? company.name
          : `${company.name} (inactive)`,
    })),
  );
  const company = selectEl(companies, state.rosterCompany);
  company.id = "roster-company";
  company.setAttribute("aria-label", t("Company"));
  filters.append(search, status, company);

  const tableCard = el("section", "card");
  const tableHead = el("div", "roster-table-head");
  tableHead.append(el("h2", null, t("Workers")));
  const workers = rosterWorkers(payload);
  tableHead.append(
    el(
      "p",
      "hint",
      workers.length === (payload.workers || []).length
        ? t("Showing {count} workers", { count: String(workers.length) })
        : t("Showing {shown} of {count} workers", {
            shown: String(workers.length),
            count: String((payload.workers || []).length),
          }),
    ),
  );
  tableCard.append(tableHead);
  if (!(payload.workers || []).length) {
    tableCard.append(el("p", "empty-copy", t("No workers yet.")));
  } else if (!workers.length) {
    tableCard.append(el("p", "empty-copy", t("No workers match that search.")));
  } else {
    const wrap = el("div", "roster-wrap");
    const table = document.createElement("table");
    table.className = "roster-table";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const label of [t("Name"), t("Trade / profession"), t("Company"), t("Pay rate"), t("Status"), t("Jobs")]) {
      headRow.append(el("th", null, label));
    }
    head.append(headRow);
    const body = document.createElement("tbody");
    for (const worker of workers) {
      const row = document.createElement("tr");
      row.dataset.workerName = worker.name;
      const nameCell = document.createElement("td");
      nameCell.append(workerButton(worker.name, worker.id));
      row.append(
        nameCell,
        el("td", null, worker.trade || "—"),
        assignmentCell(worker),
        el("td", null, formatPay(worker.hourlyRate)),
        statusCell(worker),
        el("td", null, String(worker.jobCount)),
      );
      body.append(row);
    }
    table.append(head, body);
    wrap.append(table);
    tableCard.append(wrap);
  }
  panels.roster.append(header, filters, tableCard);
}

function renderAddEmployee(payload) {
  state.rosterView = "add";
  panels.roster.replaceChildren();
  const back = el("button", "ghost roster-back", t("← Back to Roster"));
  back.type = "button";
  back.id = "roster-add-back";
  const createCard = el("section", "card");
  createCard.append(el("h2", null, t("Add employee")));
  createCard.append(el("p", "hint", t("Name is required. Leave any other field blank if you do not have it yet.")));
  const form = el("form", "dash-form");
  form.id = "create-worker";
  const name = document.createElement("input");
  name.name = "name";
  name.required = true;
  name.maxLength = 80;
  name.autocomplete = "off";
  name.placeholder = t("Full name");
  const username = document.createElement("input");
  username.name = "username";
  username.maxLength = 40;
  username.autocomplete = "off";
  username.autocapitalize = "none";
  username.spellcheck = false;
  username.placeholder = t("Optional. Made from the name if blank.");
  const workerPin = pinBox({ prefill: true, placeholder: t("6+ digits (auto-generated)") });
  const pin = workerPin.input;
  pin.name = "pin";
  pin.minLength = 6;
  const companyOptions = payload.companies
    .filter((company) => !company.archived)
    .map((company) => ({
      value: company.id,
      label: company.active ? company.name : `${company.name} (inactive)`,
    }));
  const company = selectEl([{ value: "", label: t("No company yet") }, ...companyOptions], "");
  company.name = "companyId";
  const rate = document.createElement("input");
  rate.name = "hourlyRate";
  rate.type = "number";
  rate.min = "0.01";
  rate.max = "500";
  rate.step = "0.01";
  rate.inputMode = "decimal";
  rate.placeholder = "$ / hr";
  const active = selectEl(
    [
      { value: "yes", label: t("Active") },
      { value: "no", label: t("Deactivated") },
    ],
    "yes",
  );
  active.name = "active";
  function textInput(fieldName, max, extra = {}) {
    const input = document.createElement("input");
    input.name = fieldName;
    input.maxLength = max;
    input.autocomplete = "off";
    if (extra.type) input.type = extra.type;
    if (extra.inputMode) input.inputMode = extra.inputMode;
    if (extra.placeholder) input.placeholder = extra.placeholder;
    return input;
  }
  const taxClass = selectEl(
    [
      { value: "", label: t("Not entered") },
      { value: "individual", label: t("Individual / sole proprietor") },
      { value: "llc", label: "LLC" },
      { value: "c_corp", label: t("C Corporation") },
      { value: "s_corp", label: t("S Corporation") },
      { value: "partnership", label: t("Partnership") },
    ],
    "",
  );
  taxClass.name = "taxClass";
  const actions = el("div", "button-row span-2");
  const submit = el("button", "primary-dark", t("Add employee"));
  submit.type = "submit";
  const cancel = el("button", "ghost", t("Cancel"));
  cancel.type = "button";
  cancel.id = "roster-add-cancel";
  actions.append(submit, cancel);
  const nameLabel = field(`${t("Name")} *`, name, "span-2");
  form.append(
    el("h3", "span-2 roster-section", t("Person")),
    nameLabel,
    field(t("Username"), username),
    field(t("PIN"), workerPin.wrap),
    field(t("Status"), active),
    el("h3", "span-2 roster-section", t("Contact")),
    field(t("Phone"), textInput("phone", 20, { type: "tel", inputMode: "tel", placeholder: "(555) 010-2000" })),
    field(t("Email"), textInput("email", 120, { type: "email", placeholder: "worker@example.com" })),
    field(t("Street address"), textInput("address1", 80, { placeholder: t("Street address") }), "span-2"),
    field(t("Apartment"), textInput("address2", 40, { placeholder: t("Apt / Unit") })),
    field(t("City"), textInput("city", 60, { placeholder: t("City") })),
    field(t("State"), textInput("state", 2, { placeholder: "TX" })),
    field(t("ZIP code"), textInput("zip", 10, { inputMode: "numeric", placeholder: "75098" })),
    el("h3", "span-2 roster-section", t("Work")),
    field(t("Trade / profession"), tradePicker()),
    field(t("Company"), company),
  );
  if (canEditRates()) form.append(field(t("Pay rate"), rate));
  form.append(
    el("h3", "span-2 roster-section", t("1099 / W-9")),
    field(t("Business name"), textInput("businessName", 80, { placeholder: t("Optional") })),
    field(t("Tax classification"), taxClass),
    field(t("Social Security number, ITIN, or EIN"), textInput("tin", 11, { inputMode: "numeric", placeholder: t("Optional") })),
    el("h3", "span-2 roster-section", t("Emergency contact")),
    field(t("Emergency contact name"), textInput("emergencyName", 80, { placeholder: t("Name") })),
    field(t("Relationship"), textInput("emergencyRelationship", 40, { placeholder: t("Spouse / Parent / etc.") })),
    field(t("Emergency contact phone"), textInput("emergencyPhone", 20, { type: "tel", inputMode: "tel", placeholder: "(555) 010-9999" })),
    actions,
  );
  createCard.append(form);
  panels.roster.append(back, createCard);
}

function renderProfile(worker) {
  panels.roster.replaceChildren();
  const backLabel = `Back to ${RETURN_LABELS[state.returnTab] || "Roster"}`;
  const back =
    state.returnTab === "week"
      ? el("a", "ghost roster-back", backLabel)
      : el("button", "ghost roster-back", backLabel);
  back.id = "roster-back";
  if (state.returnTab === "week") back.href = "/";
  else back.type = "button";
  const card = el("section", "card");
  card.dataset.workerName = worker.name;
  card.append(el("h2", null, worker.name));
  card.append(detailLine("Company", worker.companyName || "—"));
  card.append(detailLine(t("Job site"), worker.siteLabel || "—"));
  if (worker.hasPacket) {
    const packetLink = el("a", "ghost packet-link", t("New-hire packet"));
    packetLink.href = `/admin/workers/${encodeURIComponent(worker.id)}`;
    card.append(packetLink);
  }
  card.append(detailLine("Pay rate", formatPay(worker.hourlyRate)));
  card.append(detailLine("Status", statusLabel(worker.active)));
  card.append(detailLine("Jobs", String(worker.jobCount)));
  card.append(detailLine("Username", worker.username));
  if (worker.phone) card.append(detailLine(t("Phone"), worker.phone));
  if (worker.email) card.append(detailLine("Email", worker.email));
  card.append(detailLine(t("Trade / profession"), worker.trade || "—"));
  const tradeForm = el("form", "dash-form");
  tradeForm.id = "edit-worker-trade";
  const saveTrade = el("button", "primary-dark", t("Save trade"));
  saveTrade.type = "submit";
  tradeForm.append(field(t("Trade / profession"), tradePicker(worker.trade), "span-2"), saveTrade);
  card.append(tradeForm);
  const assignForm = el("form", "dash-form");
  assignForm.id = "edit-worker-assignment";
  const companySelect = document.createElement("select");
  companySelect.name = "companyId";
  const noCompany = document.createElement("option");
  noCompany.value = "";
  noCompany.textContent = t("No company");
  companySelect.append(noCompany);
  for (const company of state.rosterCompanies || []) {
    if (company.archived && company.id !== worker.companyId) continue;
    const option = document.createElement("option");
    option.value = company.id;
    option.textContent = company.archived ? `${company.name} (${t("Archived")})` : company.name;
    companySelect.append(option);
  }
  companySelect.value = worker.companyId || "";
  const siteSelect = document.createElement("select");
  siteSelect.name = "projectId";
  const fillSites = () => {
    siteSelect.replaceChildren();
    const none = document.createElement("option");
    none.value = "";
    none.textContent = t("No job site");
    siteSelect.append(none);
    const company = (state.rosterCompanies || []).find((item) => item.id === companySelect.value);
    for (const site of company?.sites || []) {
      const option = document.createElement("option");
      option.value = site.id;
      option.textContent = site.label || site.name;
      siteSelect.append(option);
    }
    siteSelect.value = worker.projectId || "";
    siteSelect.disabled = !companySelect.value;
  };
  companySelect.addEventListener("change", fillSites);
  fillSites();
  const saveAssign = el("button", "primary-dark", t("Save assignment"));
  saveAssign.type = "submit";
  assignForm.append(
    el("h3", "span-2", t("Company and job site")),
    field(t("Company"), companySelect),
    field(t("Job site"), siteSelect),
    saveAssign,
  );
  if (canEditRates()) {
    const rateInput = document.createElement("input");
    rateInput.name = "hourlyRate";
    rateInput.type = "number";
    rateInput.min = "0.01";
    rateInput.max = "500";
    rateInput.step = "0.01";
    rateInput.inputMode = "decimal";
    rateInput.value = worker.hourlyRate == null ? "" : String(worker.hourlyRate);
    assignForm.append(field(t("Pay rate"), rateInput));
  }
  card.append(assignForm);
  const address = [worker.address1, worker.address2, [worker.city, worker.state, worker.zip].filter(Boolean).join(" ")]
    .filter(Boolean)
    .join(", ");
  if (address) card.append(detailLine("Address", address));
  if (worker.emergencyName || worker.emergencyPhone) {
    card.append(detailLine("Emergency contact", [worker.emergencyName, worker.emergencyRelationship, worker.emergencyPhone].filter(Boolean).join(" · ")));
  }
  if (worker.hasLast4) {
    const showLast4 = el("button", "ghost", t("Show last 4"));
    showLast4.type = "button";
    showLast4.dataset.showLast4 = worker.id;
    const last4 = el("p", "pin-reveal last4-reveal");
    last4.hidden = true;
    card.append(detailLine(t("Last 4 of SSN"), "••••"), showLast4, last4);
  }
  if (worker.w9) {
    card.append(detailLine(t("1099 / W-9"), worker.w9.legalName));
    card.append(detailLine(t("Tax classification"), t(worker.w9.taxClassLabel)));
    if (worker.w9.tinOnFile === false) {
      card.append(detailLine(t("TIN"), t("Not entered")));
    } else {
      const showTin = el("button", "ghost", t("Show TIN"));
      showTin.type = "button";
      showTin.dataset.showW9Tin = worker.id;
      const tin = el("p", "pin-reveal w9-tin-reveal");
      tin.hidden = true;
      card.append(showTin, tin);
    }
  }
  if (worker.active) {
    const show = el("button", "ghost", t("Show PIN"));
    show.type = "button";
    show.dataset.showWorkerPin = worker.id;
    const revealed = el("p", "pin-reveal");
    revealed.hidden = true;
    const reset = pinBox({ placeholder: t("New PIN") });
    reset.input.className = "worker-reset-pin";
    const save = el("button", "primary-dark", t("Save PIN"));
    save.type = "button";
    save.dataset.saveWorkerPin = worker.id;
    save.dataset.workerName = worker.name;
    const resetRow = el("div", "dash-pair");
    resetRow.append(field(t("New PIN"), reset.wrap), save);
    card.append(show, revealed, resetRow);
  }
  card.append(el("h3", null, "Job history"));
  if (!worker.jobs.length) {
    card.append(el("p", "empty-copy", "No jobs yet."));
  } else {
    const history = el("ul", "job-history");
    for (const job of worker.jobs) {
      const item = el("li");
      item.dataset.weekEnding = job.weekEnding;
      item.dataset.projectName = job.projectName;
      const where = job.companyName ? `${job.projectName} (${job.companyName})` : job.projectName;
      item.textContent = `${where} · week ending ${job.weekEnding} · ${formatHours(job.hours)} hours`;
      history.append(item);
    }
    card.append(history);
  }

  const documents = el("section", "card");
  documents.append(el("h2", null, "Documents"));
  documents.append(el("p", "hint", "Uploaded by this worker. A document cannot be deleted here."));
  const files = worker.documents || [];
  if (!files.length) documents.append(el("p", "empty-copy", "No documents yet."));
  for (const doc of files) {
    const row = el("div", "document-row");
    row.dataset.documentId = doc.id;
    row.append(el("p", "detail", doc.typeLabel));
    row.append(el("p", "hint", `${doc.filename} · ${doc.centralTime}`));
    const actions = el("div", "document-actions");
    const view = el("button", "ghost", "View");
    view.type = "button";
    view.dataset.viewDocument = doc.id;
    view.dataset.filename = doc.filename;
    const download = el("button", "ghost", "Download");
    download.type = "button";
    download.dataset.downloadDocument = doc.id;
    download.dataset.filename = doc.filename;
    actions.append(view, download);
    row.append(actions);
    documents.append(row);
  }

  const notes = el("section", "card");
  notes.append(el("h2", null, "Notes"));
  notes.append(el("p", "hint", "Newest first. A note cannot be edited or deleted."));
  if (!worker.notes.length) notes.append(el("p", "empty-copy", "No notes yet."));
  for (const note of worker.notes) {
    const item = el("article", "note-card");
    item.dataset.noteId = String(note.id);
    item.append(el("p", "audit-meta", `${note.author} · ${note.centralTime}`));
    item.append(el("p", null, note.body));
    notes.append(item);
  }
  const form = el("form", "dash-form");
  form.id = "add-note";
  const body = document.createElement("textarea");
  body.name = "body";
  body.required = true;
  body.maxLength = 2000;
  const save = el("button", "primary-dark", "Add note");
  save.type = "submit";
  form.append(field("Note", body, "span-2"), save);
  notes.append(form);
  const officeNote = el("section", "card worker-note");
  officeNote.append(el("h2", null, "Office note"));
  officeNote.append(el("p", "hint", "One note per worker. The crew cannot see or submit these."));
  const officeForm = el("form", "dash-form");
  officeForm.id = "worker-office-note";
  const officeArea = document.createElement("textarea");
  officeArea.name = "note";
  officeArea.maxLength = 2000;
  officeArea.value = worker.note || "";
  const officeSave = el("button", "primary-dark", "Save note");
  officeSave.type = "submit";
  officeForm.append(field("Note", officeArea, "span-2"), officeSave);
  officeNote.append(officeForm);

  panels.roster.append(back, card, officeNote, documents, notes);
}

function renderAdminPunchActions(pairs, punch) {
  if (state.editingPunchId === punch.id) {
    pairs.append(punchEditForm(punch, { openOut: !punch.clockOutAt }));
    const cancel = el("button", "ghost", t("Cancel"));
    cancel.type = "button";
    cancel.dataset.cancelPunchEdit = punch.id;
    pairs.append(cancel);
    return;
  }
  const edit = el("button", "ghost", t("Edit time"));
  edit.type = "button";
  edit.dataset.openPunchEdit = punch.id;
  pairs.append(edit);
}

function fillCompanyWorkerDrop(drop, payload) {
  fillWorkerDrop(drop, payload, {
    weekNav: true,
    lunchEditor: true,
    renderPunchActions: renderAdminPunchActions,
  });
  drop.append(
    el("p", "hint", t("Times are in the job site's local time. Changing hours clears that week's signature, and the worker signs again.")),
  );
}

function mailboxPunch(punch) {
  const item = el("li", "punch");
  item.append(
    el("p", "punch-when", `${formatPunchTime(punch.clockInAt, punch.timeZone)} – ${formatPunchTime(punch.clockOutAt, punch.timeZone)}`),
    el("p", "punch-hours", t("{hours} h", { hours: formatHours(punch.hours) })),
    renderMapPreview(punch.clockInLocation, { label: "In", siteCheck: punch.clockInSite }),
    renderMapPreview(punch.clockOutLocation, { label: "Out", siteCheck: punch.clockOutSite }),
  );
  if (punch.clockInAddress) {
    item.append(el("p", "loc-line", t("Work site: {address}", { address: punch.clockInAddress })));
  }
  const inn = document.createElement("input");
  inn.type = "datetime-local";
  inn.className = "correct-in";
  inn.value = punch.clockInWall || "";
  inn.dataset.timeZone = punch.timeZone || "America/Chicago";
  const out = document.createElement("input");
  out.type = "datetime-local";
  out.className = "correct-out";
  out.value = punch.clockOutWall || "";
  out.dataset.timeZone = punch.timeZone || "America/Chicago";
  const reason = document.createElement("input");
  reason.className = "correct-reason";
  reason.maxLength = 500;
  reason.placeholder = t("Why this time changed");
  reason.required = true;
  const save = el("button", "ghost", t("Fix hours"));
  save.type = "button";
  save.dataset.correctPunch = punch.id;
  const inLabel = el("label", null, t("Clock in"));
  inLabel.append(inn);
  const outLabel = el("label", null, t("Clock out"));
  outLabel.append(out);
  const reasonLabel = el("label", null, t("Reason"));
  reasonLabel.append(reason);
  item.append(inLabel, outLabel, reasonLabel, save);
  return item;
}

function renderPinNotice(item) {
  const card = el("article", "card");
  card.dataset.mailboxId = item.id;
  card.append(el("h2", null, item.name));
  card.append(el("p", null, t("PIN change")));
  card.append(
    el(
      "p",
      null,
      t("{name} ({role}, {company}) changed their PIN.", {
        name: item.name,
        role: t(item.role),
        company: item.companyName,
      }),
    ),
  );
  card.append(
    el(
      "p",
      "pin-reveal",
      item.pin ? t("The new PIN is {pin}.", { pin: item.pin }) : t("Not viewable – set a new PIN to view"),
    ),
  );
  card.append(el("p", null, item.status === "handled" ? t("Status: handled") : t("Status: open")));
  card.append(el("p", "hint", t("When: {when}", { when: formatWhen(item.createdAt) })));
  if (item.status !== "handled") {
    const actions = el("div", "button-row");
    const handle = el("button", "primary-dark", t("Mark handled"));
    handle.type = "button";
    handle.dataset.handle = item.id;
    actions.append(handle);
    card.append(actions);
  }
  const error = el("p", "form-error");
  error.hidden = true;
  card.append(error);
  return card;
}

function renderSignupNotice(item) {
  const card = el("article", "card");
  card.dataset.mailboxId = item.id;
  card.append(el("h2", null, item.name));
  card.append(el("p", null, item.stage === "w9" ? t("1099 / W-9 finished") : t("Existing employee sign-up")));
  const line = item.stage === "w9"
    ? t("{name} chose username {username} and finished the 1099 / W-9.", {
        name: item.name,
        username: item.username,
      })
    : item.phone
      ? t("{name} ({phone}) chose username {username} and is waiting for approval.", {
          name: item.name,
          phone: item.phone,
          username: item.username,
        })
      : t("{name} chose username {username} and is waiting for approval.", {
          name: item.name,
          username: item.username,
        });
  card.append(el("p", null, line));
  const link = el("a", "primary-dark", t("Review and approve"));
  link.href = `/admin/applicants?id=${encodeURIComponent(item.applicationId)}`;
  card.append(link);
  card.append(el("p", null, item.status === "handled" ? t("Status: handled") : t("Status: open")));
  card.append(el("p", "hint", t("When: {when}", { when: formatWhen(item.createdAt) })));
  if (item.status !== "handled") {
    const actions = el("div", "button-row");
    const handle = el("button", "primary-dark", t("Mark handled"));
    handle.type = "button";
    handle.dataset.handle = item.id;
    actions.append(handle);
    card.append(actions);
  }
  const error = el("p", "form-error");
  error.hidden = true;
  card.append(error);
  return card;
}

function renderMailbox(payload) {
  panels.mailbox.replaceChildren();
  const stack = el("div", "stack");
  const items = payload?.items || [];
  if (!items.length) stack.append(el("p", "empty-copy", t("No mailbox items.")));
  for (const item of items) {
    if (item.kind === "pin") {
      stack.append(renderPinNotice(item));
      continue;
    }
    if (item.kind === "signup") {
      stack.append(renderSignupNotice(item));
      continue;
    }
    const card = el("article", "card");
    card.dataset.mailboxId = item.id;
    card.append(el("h2", null, item.workerName));
    card.append(el("p", null, item.projectName));
    card.append(el("p", "hint", t("Week of {start} to {end}", {
      start: formatCalendar(item.weekStart),
      end: formatCalendar(item.weekEnding),
    })));
    card.append(el("p", null, item.kind === "hours" ? t("Hour edit") : t("Flag")));
    card.append(el("p", null, item.status === "handled" ? t("Status: handled") : t("Status: open")));
    card.append(el("p", null, t("Who: {name}", { name: item.actorName })));
    card.append(el("p", null, `${t("Note")}: ${item.note}`));
    card.append(el("p", "hint", t("When: {when}", { when: formatWhen(item.createdAt) })));
    const responsible = item.responsible
      ? t("Responsible: {name}", {
          name: item.responsible.username
            ? `${item.responsible.name} (${item.responsible.username})`
            : item.responsible.name,
        })
      : t("No one assigned");
    card.append(el("p", null, responsible));
    const actions = el("div", "button-row");
    const open = el("button", "ghost", t("Open the week"));
    open.type = "button";
    open.dataset.openWeek = item.id;
    actions.append(open);
    if (item.status !== "handled") {
      const handle = el("button", "primary-dark", t("Mark handled"));
      handle.type = "button";
      handle.dataset.handle = item.id;
      actions.append(handle);
    }
    card.append(actions);
    const punches = item.punches || [];
    if (!punches.length) {
      card.append(el("p", "hint", t("No punches for this week.")));
    } else {
      const list = el("ul", "punch-log");
      for (const punch of punches) list.append(mailboxPunch(punch));
      card.append(list);
    }
    const error = el("p", "form-error");
    error.hidden = true;
    card.append(error);
    stack.append(card);
  }
  panels.mailbox.append(stack);
}

async function loadMailbox() {
  const payload = await api("/api/admin/mailbox");
  renderMailbox(payload);
  paintMailboxBadge(payload);
  await loadPendingApprovals();
}

function pendingBannerText(count) {
  if (count === 1) return t("1 existing employee waiting for approval");
  return t("{count} existing employees waiting for approval", { count });
}

function paintPendingApprovals(payload) {
  const count = Number(payload?.count) || 0;
  const banner = document.querySelector("#pending-banner");
  const text = document.querySelector("#pending-banner-text");
  const review = document.querySelector("#pending-review");
  const applicantsBadge = document.querySelector("#applicants-count");
  banner.hidden = count < 1;
  applicantsBadge.hidden = count < 1;
  applicantsBadge.textContent = count ? String(count) : "";
  text.textContent = count ? pendingBannerText(count) : "";
  const only = count === 1 ? payload.applicants?.[0]?.applicationId : "";
  review.href = only ? `/admin/applicants?id=${encodeURIComponent(only)}` : "/admin/applicants";
  state.pendingApprovals = payload;
}

function paintMailboxBadge(payload) {
  const mailboxBadge = document.querySelector("#mailbox-count");
  const count = (payload?.items || []).filter((item) => item.status === "open").length;
  mailboxBadge.hidden = count < 1;
  mailboxBadge.textContent = count ? String(count) : "";
}

async function loadMailboxBadge() {
  paintMailboxBadge(await api("/api/admin/mailbox"));
}

async function loadPendingApprovals() {
  paintPendingApprovals(await api("/api/admin/pending-approvals"));
}

function renderActivity(payload, directory) {
  const names = nameIndex(directory);
  panels.activity.replaceChildren();
  const intro = el("p", "hint", t("Newest first. This log is append-only."));
  const stack = el("div", "stack");
  if (!payload.entries.length) stack.append(el("p", "empty-copy", t("No activity yet.")));
  for (const entry of payload.entries) {
    const summary = activitySummary(entry, names);
    const card = el("article", "card");
    card.dataset.action = entry.action;
    const head = el("div", "audit-head");
    const title = el("h2", "audit-action");
    const workerId = activityWorkerId(entry);
    if (workerId && summary.name) {
      title.append(`${summary.label} · `);
      title.append(workerButton(summary.name, workerId));
    } else {
      title.textContent = summary.title;
    }
    head.append(title);
    head.append(el("p", "audit-meta", summary.meta));
    card.append(head);
    if (summary.lines.length === 0) {
      card.append(el("p", "audit-change", t("No field changes.")));
    } else {
      const list = el("ul", "audit-changes");
      for (const line of summary.lines) list.append(el("li", "audit-change", line));
      card.append(list);
    }
    const details = el("div", "audit-details");
    const toggle = el("button", "audit-toggle", t("Show details"));
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    const raw = el("div", "audit-json audit-raw");
    raw.hidden = true;
    raw.append(jsonBlock(t("Before"), redactRecord(entry.before)), jsonBlock(t("After"), redactRecord(entry.after)));
    details.append(toggle, raw);
    card.append(details);
    stack.append(card);
  }
  panels.activity.append(intro, stack);
}

function jsonBlock(label, value) {
  const wrap = el("div");
  wrap.append(el("p", "hint", label));
  const raw = value == null ? "—" : JSON.stringify(value, null, 2).replaceAll("[redacted]", t("[redacted]"));
  const pre = el("pre", "dash-json", raw);
  wrap.append(pre);
  return wrap;
}

function renderRevealedKey(revealed) {
  const box = el("section", "card");
  box.append(el("h2", null, revealed.label));
  box.append(el("p", "hint", t("Copy this key now. It will not be shown again.")));
  const value = document.createElement("input");
  value.id = "new-key-value";
  value.readOnly = true;
  value.value = revealed.token;
  value.spellcheck = false;
  value.autocomplete = "off";
  const copy = el("button", "primary-dark", t("Copy"));
  copy.type = "button";
  copy.id = "copy-key";
  box.append(value, copy);
  return box;
}

function renderCreateKeyForm() {
  const form = document.createElement("form");
  form.id = "create-key";
  form.className = "card";
  const input = document.createElement("input");
  input.name = "label";
  input.required = true;
  input.maxLength = 80;
  input.autocomplete = "off";
  const submit = el("button", "primary-dark", t("Create key"));
  submit.type = "submit";
  form.append(el("h2", null, t("New key")), field(t("Label"), input), submit);
  return form;
}

function renderKeyCard(key) {
  const card = el("section", "card");
  card.dataset.keyId = key.id;
  card.append(el("h2", null, key.label));
  card.append(detailLine(t("Created by"), key.createdBy || "—"));
  card.append(detailLine(t("Created"), formatWhen(key.createdAt)));
  card.append(detailLine(t("Last used"), key.lastUsedAt ? formatWhen(key.lastUsedAt) : t("Never")));
  card.append(detailLine(t("Status"), key.status === "active" ? t("Active") : t("Revoked")));
  if (key.status === "active") {
    const revoke = el("button", "ghost", t("Revoke"));
    revoke.type = "button";
    revoke.dataset.revokeKey = key.id;
    revoke.dataset.revokeLabel = key.label;
    card.append(revoke);
  }
  return card;
}

function renderKeys(payload) {
  panels.keys.replaceChildren();
  panels.keys.append(el("p", "hint", t("Keys let a bot act as an admin. A new key is shown once. Only a hash is stored.")));
  if (state.revealedKey) panels.keys.append(renderRevealedKey(state.revealedKey));
  panels.keys.append(renderCreateKeyForm());
  const stack = el("div", "stack");
  if (!payload.keys.length) stack.append(el("p", "empty-copy", t("No keys yet.")));
  for (const key of payload.keys) stack.append(renderKeyCard(key));
  panels.keys.append(stack);
}

async function loadKeys() {
  const payload = await api("/api/admin/agent-tokens");
  renderKeys(payload);
}

function renderInviteResult(invite) {
  const box = el("section", "card");
  box.id = "invite-result";
  box.append(el("h2", null, t("Set-password link")));
  box.append(el("p", "hint", t("Copy this link now. It works once and expires in 72 hours.")));
  box.append(el("p", null, `${invite.admin.name} · ${invite.admin.username}`));
  const value = document.createElement("input");
  value.id = "invite-link";
  value.readOnly = true;
  value.value = invite.url;
  value.spellcheck = false;
  value.autocomplete = "off";
  const copy = el("button", "primary-dark", t("Copy link"));
  copy.type = "button";
  copy.id = "copy-invite-link";
  box.append(value, copy);
  box.append(el("p", "hint", t("Expires {when}.", { when: invite.expiresCentral })));
  return box;
}

function renderAdminCard(admin) {
  const card = el("section", "card");
  card.dataset.adminId = admin.id;
  card.append(el("h2", null, admin.name));
  card.append(el("p", "hint", admin.username));
  card.append(el("p", null, admin.active ? t("Active") : t("Inactive")));
  const button = el("button", "primary-dark", t("Create set-password link"));
  button.type = "button";
  button.dataset.createInvite = admin.id;
  card.append(button);
  return card;
}

function renderAdmins(payload) {
  const previous = document.querySelector("#add-admin-form");
  const draft = previous
    ? { name: previous.name.value, username: previous.username.value }
    : { name: "", username: "" };
  panels.admins.replaceChildren();
  panels.admins.append(
    el(
      "p",
      "hint",
      t("Add an admin or make a one-time link so they can set their own password. Do not send a password."),
    ),
  );
  if (state.revealedInvite) panels.admins.append(renderInviteResult(state.revealedInvite));
  const form = document.createElement("form");
  form.id = "add-admin-form";
  form.className = "card";
  const name = document.createElement("input");
  name.name = "name";
  name.required = true;
  name.maxLength = 80;
  name.autocomplete = "off";
  name.value = draft.name;
  const username = document.createElement("input");
  username.name = "username";
  username.required = true;
  username.maxLength = 40;
  username.autocomplete = "off";
  username.autocapitalize = "none";
  username.spellcheck = false;
  username.value = draft.username;
  const submit = el("button", "primary-dark", t("Add admin"));
  submit.type = "submit";
  form.append(
    el("h2", null, t("Add admin")),
    field(t("Display name"), name),
    field(t("Username"), username),
    el("p", "hint", t("No password is needed now. You will get a one-time link to share.")),
    submit,
  );
  panels.admins.append(form);
  const stack = el("div", "stack");
  const admins = payload.admins || [];
  if (!admins.length) stack.append(el("p", "empty-copy", t("No active admins.")));
  for (const admin of admins) stack.append(renderAdminCard(admin));
  panels.admins.append(stack);
  document.querySelector("#invite-result")?.scrollIntoView({ block: "start" });
}

async function loadAdmins() {
  const payload = await api("/api/admin/admins");
  renderAdmins(payload);
}

async function loadOut() {
  const [payload, week, assignments] = await Promise.all([
    api(`/api/admin/out?scope=${state.scope}`),
    api("/api/admin/week"),
    api("/api/admin/assignments"),
  ]);
  renderOut(payload, week, assignments);
}

async function loadCompanies() {
  const [payload, assignments] = await Promise.all([
    api(`/api/admin/companies?scope=${state.scope}${state.companyArchived ? "&archived=1" : ""}`),
    api("/api/admin/assignments"),
  ]);
  state.companiesPayload = payload;
  state.assignmentsPayload = assignments;
  renderCompanies(payload, assignments);
}

function formatDay(iso) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale(), {
    timeZone: "America/Chicago",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function removalText(record) {
  if (record.kind === "applicant") {
    return record.hasPacket
      ? t("Removes the application and the new-hire packet: 1099 / W-9, I-9, direct deposit, and signature.")
      : t("Removes the application.");
  }
  return record.hasPacket
    ? t("Removes the name, sign-in, and new-hire packet. Hours and pay rates stay.")
    : t("Removes the name and sign-in. Hours and pay rates stay.");
}

function kindLabel(kind) {
  if (kind === "applicant") return t("Applicant");
  if (kind === "former_admin") return t("Former admin");
  return t("Former worker");
}

function renderRecords(payload) {
  panels.records.replaceChildren();
  const setting = el("form", "card");
  setting.id = "retention-form";
  const years = el("input");
  years.id = "retention-years";
  years.name = "years";
  years.type = "number";
  years.min = "1";
  years.max = "25";
  years.step = "1";
  years.inputMode = "numeric";
  years.required = true;
  years.value = String(payload.years);
  const label = el("label", null, t("Years"));
  label.htmlFor = "retention-years";
  const save = el("button", "primary-dark", t("Save"));
  save.type = "submit";
  setting.append(
    el("h2", null, t("Record retention")),
    label,
    years,
    save,
    el("p", "hint", t("How long to keep personal records for applicants and former workers.")),
    el("p", "hint", t("Nothing is deleted on its own. Use Delete expired records when you are ready.")),
  );
  if (payload.taxWarning) {
    const warning = el(
      "p",
      "banner failure",
      t("Tax records such as the 1099 / W-9 and pay data are normally kept 4 years. This period is under 4 years. Hours and pay rates stay. A lawyer should confirm this period."),
    );
    warning.id = "retention-warning";
    warning.setAttribute("role", "status");
    setting.append(warning);
  }
  panels.records.append(setting);

  const list = el("section", "card");
  list.append(el("h2", null, t("Records past retention")));
  if (!payload.records.length) {
    list.append(el("p", "empty-copy", t("No records are past the retention period.")));
    panels.records.append(list);
    return;
  }

  if (state.pendingDelete) {
    const count = state.pendingDelete.recordId ? 1 : payload.records.length;
    const box = el("div", "banner failure");
    box.id = "retention-confirm-box";
    box.setAttribute("role", "alert");
    box.append(el(
      "p",
      null,
      count === 1
        ? t("This permanently removes personal details from {count} expired record. Hours and pay rates stay. The activity log stores the record ID and field names, not the values.", { count })
        : t("This permanently removes personal details from {count} expired records. Hours and pay rates stay. The activity log stores record IDs and field names, not the values.", { count }),
    ));
    const row = el("div", "button-row");
    const confirm = el("button", "primary-dark", t("Confirm delete"));
    confirm.id = "retention-confirm";
    confirm.type = "button";
    const cancel = el("button", "ghost", t("Cancel"));
    cancel.id = "retention-cancel";
    cancel.type = "button";
    row.append(confirm, cancel);
    box.append(row);
    list.append(box);
  }

  for (const record of payload.records) {
    const card = el("article", "worker");
    card.dataset.recordId = record.id;
    card.append(el("h3", null, record.name));
    card.append(el("p", null, kindLabel(record.kind)));
    card.append(el(
      "p",
      null,
      record.anchorKind === "application"
        ? t("Applied {date}", { date: formatDay(record.anchor) })
        : t("Left on {date}", { date: formatDay(record.anchor) }),
    ));
    card.append(el("p", null, t("Eligible since {date}", { date: formatDay(record.eligibleOn) })));
    if (record.i9Governs && record.i9EligibleOn) {
      card.append(el(
        "p",
        "hint",
        t("Form I-9 is kept until {date}. That is the later of 3 years after the hire date or 1 year after the worker left.", {
          date: formatDay(record.i9EligibleOn),
        }),
      ));
    }
    card.append(el("p", "hint", removalText(record)));
    if (!state.pendingDelete) {
      const button = el("button", "ghost", t("Delete this record"));
      button.type = "button";
      button.dataset.deleteRecord = record.id;
      card.append(button);
    }
    list.append(card);
  }

  if (!state.pendingDelete) {
    const all = el("button", "primary-dark", t("Delete expired records"));
    all.id = "retention-ask-all";
    all.type = "button";
    list.append(all);
  }
  panels.records.append(list);
}

async function loadRecords() {
  const payload = await api("/api/admin/retention");
  state.retention = payload;
  renderRecords(payload);
}

async function loadRoster() {
  const payload = await api("/api/admin/roster");
  state.rosterCompanies = payload.companies || [];
  state.rosterPayload = payload;
  renderRoster(payload);
}

function showRosterPanel() {
  state.tab = "roster";
  for (const name of TABS) {
    const on = name === "roster";
    document.querySelector(`#tab-${name}`).setAttribute("aria-selected", on ? "true" : "false");
    panels[name].hidden = !on;
  }
  scopeSwitch.hidden = true;
  syncNavGroups("roster");
  closeNavIfMobile();
  armTimer();
}

async function loadCompanyWorkerDrop(row) {
  const drop = row.querySelector(".worker-drop");
  const params = new URLSearchParams();
  if (state.companyHoursWeek && isValidISODate(state.companyHoursWeek)) {
    params.set("weekEnding", state.companyHoursWeek);
  }
  const query = params.toString();
  const path = `/api/admin/companies/${encodeURIComponent(row.dataset.companyId)}/workers/${encodeURIComponent(row.dataset.workerId)}`;
  const payload = await api(query ? `${path}?${query}` : path);
  state.companyHoursWeek = payload.thisWeek?.weekEnding || "";
  if (!row.classList.contains("open")) return;
  fillCompanyWorkerDrop(drop, payload);
  drop.dataset.loaded = "1";
}

async function toggleCompanyWorkerRow(row) {
  if (row.classList.contains("open")) {
    setRowOpen(row, false);
    if (state.companyOpenWorker?.workerId === row.dataset.workerId) state.companyOpenWorker = null;
    state.editingPunchId = null;
    return;
  }
  for (const open of panels.companies.querySelectorAll(".worker-row.open")) setRowOpen(open, false);
  const drop = row.querySelector(".worker-drop");
  setRowOpen(row, true);
  state.companyOpenWorker = { companyId: row.dataset.companyId, workerId: row.dataset.workerId };
  drop.replaceChildren();
  drop.append(el("p", "hint", t("Loading…")));
  await loadCompanyWorkerDrop(row);
}

async function refreshOpenCompanyWorker() {
  const open = state.companyOpenWorker;
  if (!open) return;
  const row = panels.companies.querySelector(`.worker-row[data-worker-id="${CSS.escape(open.workerId)}"]`);
  if (!row) return;
  setRowOpen(row, true);
  await loadCompanyWorkerDrop(row);
}

async function openWorker(workerId, origin) {
  if (!state.rosterCompanies.length) {
    const roster = await api("/api/admin/roster");
    state.rosterCompanies = roster.companies || [];
  }
  const worker = await api(`/api/admin/employees/${workerId}`);
  state.returnTab = origin;
  state.workerId = worker.id;
  showRosterPanel();
  renderProfile(worker);
}

async function loadProfile(workerId) {
  const worker = await api(`/api/admin/employees/${workerId}`);
  state.workerId = worker.id;
  renderProfile(worker);
}

async function loadActivity() {
  const payload = await api("/api/admin/activity?limit=100");
  let directory = { admins: [], companies: [], unassigned: [], allCompanies: [] };
  try {
    directory = await api("/api/admin/companies?scope=all");
  } catch (error) {
    if (error?.redirect) throw error;
  }
  renderActivity(payload, directory);
}

function setPasswordFeedback(error, success) {
  const errorEl = document.querySelector("#password-error");
  const successEl = document.querySelector("#password-success");
  errorEl.hidden = !error;
  errorEl.textContent = error || "";
  successEl.hidden = !success;
  successEl.textContent = success || "";
}

function setNavOpen(open) {
  const nav = document.querySelector("#admin-nav");
  const backdrop = document.querySelector("#admin-nav-backdrop");
  const button = document.querySelector("#admin-menu-open");
  nav.classList.toggle("open", open);
  nav.dataset.open = open ? "true" : "false";
  backdrop.hidden = !open;
  button.setAttribute("aria-expanded", open ? "true" : "false");
  document.body.classList.toggle("admin-nav-open", open);
}

function setNavGroup(id, open) {
  const button = document.querySelector(`#${id}`);
  const items = document.querySelector(`#${id}-items`);
  if (!button || !items) return;
  button.setAttribute("aria-expanded", open ? "true" : "false");
  items.hidden = !open;
}

function syncNavGroups(tab) {
  const logs = tab === "activity" || tab === "records";
  const settings = tab === "password" || tab === "admins" || tab === "phones" || tab === "keys";
  if (logs) setNavGroup("nav-logs", true);
  if (settings) setNavGroup("nav-settings", true);
}

function closeNavIfMobile() {
  if (window.matchMedia("(max-width: 799px)").matches) setNavOpen(false);
}

function applyRoleNav() {
  const invoiceTab = document.querySelector("#tab-invoice");
  if (!invoiceTab) return;
  const allowed = canEditRates();
  invoiceTab.hidden = !allowed;
  if (!allowed && (state.tab === "invoice" || location.hash === "#invoice")) {
    state.tab = "out";
    if (location.hash === "#invoice") history.replaceState(null, "", `${location.pathname}${location.search}`);
  }
}

async function showTab(tab) {
  if (tab === "invoice" && !canEditRates()) tab = "out";
  state.tab = tab;
  for (const name of TABS) {
    const on = name === tab;
    document.querySelector(`#tab-${name}`).setAttribute("aria-selected", on ? "true" : "false");
    panels[name].hidden = !on;
  }
  syncNavGroups(tab);
  closeNavIfMobile();
  scopeSwitch.hidden =
    tab === "mailbox" ||
    tab === "invoice" ||
    tab === "activity" ||
    tab === "password" ||
    tab === "admins" ||
    tab === "roster" ||
    tab === "phones" ||
    tab === "keys" ||
    tab === "records";
  companyListSwitch.hidden = tab !== "companies";
  armTimer();
  if (tab === "out") await loadOut();
  else if (tab === "mailbox") await loadMailbox();
  else if (tab === "invoice") await loadInvoice();
  else if (tab === "companies") await loadCompanies();
  else if (tab === "roster") {
    state.workerId = null;
    state.returnTab = null;
    state.rosterView = "list";
    await loadRoster();
  } else if (tab === "activity") await loadActivity();
  else if (tab === "admins") await loadAdmins();
  else if (tab === "phones") await loadPhones();
  else if (tab === "keys") await loadKeys();
  else if (tab === "records") {
    state.pendingDelete = null;
    await loadRecords();
  }
}

function setScope(scope) {
  state.scope = scope;
  document.querySelector("#scope-mine").setAttribute("aria-pressed", scope === "mine" ? "true" : "false");
  document.querySelector("#scope-all").setAttribute("aria-pressed", scope === "all" ? "true" : "false");
}

function formData(form) {
  return Object.fromEntries(new FormData(form));
}

function renderPhones(payload) {
  panels.phones.replaceChildren();
  panels.phones.append(el("h2", null, t("Phones set up")));
  panels.phones.append(
    el(
      "p",
      "hint",
      t("Each person can turn this on from their phone after they sign in with a PIN or password. Revoke a phone here if it is lost."),
    ),
  );
  const people = new Map();
  for (const device of payload.devices || []) {
    if (!people.has(device.employeeId)) {
      people.set(device.employeeId, {
        name: device.name,
        username: device.username,
        role: device.role,
        active: device.active,
        devices: [],
      });
    }
    people.get(device.employeeId).devices.push(device);
  }
  if (people.size === 0) {
    panels.phones.append(el("p", "empty-copy", t("No phones are set up yet.")));
    return;
  }
  for (const person of people.values()) {
    const card = el("section", "card");
    const role = isOfficeAdmin(person.role) ? t("Admin") : t("Worker");
    card.append(el("h2", null, `${person.name} (${person.username})`));
    card.append(el("p", "detail", role));
    if (!person.active) {
      card.append(el("p", "hint", t("This person is inactive, so fingerprint login is off.")));
    }
    for (const device of person.devices) {
      const block = el("div", "phone-row");
      block.append(el("h3", null, device.label));
      block.append(el("p", "detail", t("Added {when}", { when: formatWhen(device.createdAt) })));
      block.append(
        el(
          "p",
          "detail",
          device.lastUsedAt ? t("Last used {when}", { when: formatWhen(device.lastUsedAt) }) : t("Not used yet"),
        ),
      );
      if (device.revokedAt) {
        block.append(el("p", "detail", t("Revoked")));
      } else {
        const revoke = el("button", "ghost", t("Revoke this phone"));
        revoke.type = "button";
        revoke.dataset.revokePasskey = device.id;
        revoke.dataset.revokeLabel = device.label;
        revoke.dataset.revokeName = person.name;
        block.append(revoke);
      }
      card.append(block);
    }
    panels.phones.append(card);
  }
}

async function loadPhones() {
  renderPhones(await api("/api/admin/passkeys"));
}

async function refreshDashPasskey() {
  const card = document.querySelector("#dash-passkey");
  if (!passkeySupported()) {
    card.hidden = true;
    state.passkeyReady = false;
    return;
  }
  let devices = [];
  try {
    devices = (await api("/api/passkeys")).devices || [];
  } catch (error) {
    if (error?.redirect) throw error;
  }
  const ready = devices.some((device) => device.id === savedPasskeyId());
  if (!ready) rememberPasskeyId("");
  state.passkeyReady = ready;
  paintPasskeyCard(card, { ready });
}

function bind() {
  function logoutAdmin() {
    const token = state.token;
    state.revealedInvite = null;
    state.revealedKey = null;
    setStatus("");
    setError("");
    setNavOpen(false);
    showAdminLogin("");
    if (!token) return;
    fetch("/api/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  }
  document.querySelector("#logout").addEventListener("click", logoutAdmin);
  document.querySelector("#logout-mobile").addEventListener("click", logoutAdmin);

  document.querySelector("#admin-menu-open").addEventListener("click", () => setNavOpen(true));
  document.querySelector("#admin-menu-close").addEventListener("click", () => setNavOpen(false));
  document.querySelector("#admin-nav-backdrop").addEventListener("click", () => setNavOpen(false));
  document.querySelector("#nav-logs").addEventListener("click", () => {
    const open = document.querySelector("#nav-logs").getAttribute("aria-expanded") !== "true";
    setNavGroup("nav-logs", open);
  });
  document.querySelector("#nav-settings").addEventListener("click", () => {
    const open = document.querySelector("#nav-settings").getAttribute("aria-expanded") !== "true";
    setNavGroup("nav-settings", open);
  });
  document.querySelector("#nav-applicants").addEventListener("click", () => closeNavIfMobile());

  for (const name of TABS) {
    document.querySelector(`#tab-${name}`).addEventListener("click", () => {
      guard(async () => {
        setStatus("");
        await showTab(name);
      });
    });
  }

  panels.roster.addEventListener("input", (event) => {
    if (event.target.id !== "roster-search" || !state.rosterPayload) return;
    state.rosterQuery = event.target.value;
    const start = event.target.selectionStart;
    renderRosterList(state.rosterPayload);
    const search = document.querySelector("#roster-search");
    if (!search) return;
    search.focus();
    if (start != null) search.setSelectionRange(start, start);
  });
  panels.roster.addEventListener("change", (event) => {
    if (!state.rosterPayload) return;
    if (event.target.id === "roster-status") {
      state.rosterStatus = event.target.value;
      renderRosterList(state.rosterPayload);
    }
    if (event.target.id === "roster-company") {
      state.rosterCompany = event.target.value;
      renderRosterList(state.rosterPayload);
    }
  });

  document.querySelector("#password-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector("#password-submit");
    guard(async () => {
      setPasswordFeedback("", "");
      submit.disabled = true;
      const label = submit.textContent;
      submit.textContent = t("Changing…");
      try {
        const result = await api("/api/admin/password", {
          method: "POST",
          body: {
            currentPassword: form.currentPassword.value,
            newPassword: form.newPassword.value,
            confirmPassword: form.confirmPassword.value,
          },
        });
        form.reset();
        setPasswordFeedback(
          "",
          translateError(result.message || "Password changed. This browser stays signed in. Other sessions were signed out."),
        );
      } catch (error) {
        if (error?.redirect) throw error;
        setPasswordFeedback(translateError(error.message || "Could not change the password."), "");
      } finally {
        submit.disabled = false;
        submit.textContent = label;
      }
    });
  });

  document.querySelector("#scope-mine").addEventListener("click", () => {
    guard(async () => {
      setScope("mine");
      setStatus("");
      if (state.tab === "out") await loadOut();
      if (state.tab === "companies") await loadCompanies();
    });
  });
  document.querySelector("#scope-all").addEventListener("click", () => {
    guard(async () => {
      setScope("all");
      setStatus("");
      if (state.tab === "out") await loadOut();
      if (state.tab === "companies") await loadCompanies();
    });
  });
  document.querySelector("#company-list-open").addEventListener("click", () => {
    guard(async () => {
      setCompanyList(false);
      setStatus("");
      await loadCompanies();
    });
  });
  document.querySelector("#company-list-archived").addEventListener("click", () => {
    guard(async () => {
      setCompanyList(true);
      setStatus("");
      await loadCompanies();
    });
  });

  panels.companies.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    if (form.classList.contains("attachment-form")) {
      const input = form.querySelector('input[type="file"]');
      const submit = form.querySelector('button[type="submit"]');
      guard(async () => {
        const chosen = input.files && input.files[0];
        if (!chosen) {
          setError("Choose a file to upload.");
          return;
        }
        submit.disabled = true;
        try {
          const saved = await uploadAttachment(form.dataset.companyId, chosen);
          await loadCompanies();
          setStatus(`Uploaded ${saved.filename}.`);
        } finally {
          if (submit.isConnected) submit.disabled = false;
        }
      });
      return;
    }
    guard(async () => {
      if (form.id === "create-company") {
        const data = formData(form);
        const payload = {
          name: data.name,
          contactName: data.contactName,
          phone: data.phone,
          email: data.email,
          city: data.city,
          address: data.address,
          ownerId: data.ownerId,
          active: data.active === "yes",
          overtimeTerms: data.overtimeTerms || "",
          siteLat: data.siteLat || "",
          siteLng: data.siteLng || "",
          geofenceRadiusFt: data.geofenceRadiusFt || "",
        };
        if (canEditRates()) payload.billRates = readBillRates(form);
        const proposal = proposalFiles.get(form);
        let created;
        if (proposal) {
          const body = new FormData();
          body.append("name", payload.name);
          body.append("contactName", payload.contactName || "");
          body.append("phone", payload.phone || "");
          body.append("email", payload.email || "");
          body.append("city", payload.city || "");
          body.append("address", payload.address || "");
          body.append("ownerId", payload.ownerId);
          body.append("active", payload.active ? "yes" : "no");
          body.append("overtimeTerms", payload.overtimeTerms);
          if (canEditRates()) body.append("billRates", JSON.stringify(payload.billRates));
          body.append("siteLat", payload.siteLat);
          body.append("siteLng", payload.siteLng);
          body.append("geofenceRadiusFt", payload.geofenceRadiusFt);
          body.append("proposal", proposal, proposal.name);
          created = await api("/api/admin/companies", { method: "POST", form: body });
        } else {
          created = await api("/api/admin/companies", { method: "POST", body: payload });
        }
        proposalFiles.delete(form);
        proposalSnapshots.delete(form);
        state.companyTab = created.id;
        await loadCompanies();
        setStatus(t("Created {name}.", { name: created.name }));
        document.querySelector(`[data-company-id="${created.id}"]`)?.scrollIntoView({ block: "start" });
        return;
      }
      if (form.classList.contains("add-site-form")) {
        const data = formData(form);
        if (!String(data.name || "").trim()) {
          setError(t("Enter a site name or address."));
          return;
        }
        const created = await api("/api/admin/projects", {
          method: "POST",
          body: { companyId: form.dataset.companyId, name: data.name },
        });
        await loadCompanies();
        setStatus(t("Added site {name}.", { name: created.name }));
        return;
      }
      if (form.classList.contains("add-company-worker")) {
        const data = formData(form);
        if (!data.workerId) {
          setError(t("Choose a worker."));
          return;
        }
        if (!data.projectId) {
          setError(t("Choose a job site."));
          return;
        }
        const trade = tradeFromForm(form);
        const placeBody = {
          companyId: form.dataset.companyId,
          projectId: data.projectId,
          trade: trade.trade,
          tradeOther: trade.tradeOther,
        };
        if (canEditRates()) placeBody.hourlyRate = data.hourlyRate;
        await api(`/api/admin/employees/${data.workerId}/place`, {
          method: "POST",
          body: placeBody,
        });
        await loadCompanies();
        setStatus(t("Added the worker to this company."));
        return;
      }
      if (form.dataset.editCompany) {
        const data = formData(form);
        const saved = await api(`/api/admin/companies/${form.dataset.editCompany}`, {
          method: "POST",
          body: {
            name: data.name,
            contactName: data.contactName,
            phone: data.phone,
            email: data.email,
            city: data.city,
            address: data.address,
            active: data.active === "yes",
            overtimeTerms: data.overtimeTerms || "",
            siteLat: data.siteLat || "",
            siteLng: data.siteLng || "",
            geofenceRadiusFt: data.geofenceRadiusFt || "",
            ...(canEditRates() ? { billRates: readBillRates(form) } : {}),
          },
        });
        const proposal = proposalFiles.get(form);
        if (proposal) {
          const body = new FormData();
          body.append("proposal", proposal, proposal.name);
          await api(`/api/admin/companies/${form.dataset.editCompany}/proposals`, { method: "POST", form: body });
        }
        proposalFiles.delete(form);
        proposalSnapshots.delete(form);
        await loadCompanies();
        setStatus(t("Saved {name}.", { name: saved.name }));
      }
    });
  });

  panels.keys.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.id !== "create-key") return;
    event.preventDefault();
    guard(async () => {
      const created = await api("/api/admin/agent-tokens", {
        method: "POST",
        body: { label: String(new FormData(form).get("label") || "") },
      });
      state.revealedKey = { id: created.id, label: created.label, token: created.token };
      await loadKeys();
      setStatus(t("Key created. Copy it now. It will not be shown again."));
    });
  });

  panels.admins.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.id !== "add-admin-form") return;
    event.preventDefault();
    const submit = form.querySelector("button[type=submit]");
    guard(async () => {
      submit.disabled = true;
      const label = submit.textContent;
      submit.textContent = t("Adding…");
      try {
        const created = await api("/api/admin/admins", {
          method: "POST",
          body: { name: form.name.value, username: form.username.value },
        });
        state.revealedInvite = created;
        form.reset();
        await loadAdmins();
        setStatus(t("Admin added. Copy the set-password link now."));
      } finally {
        if (submit.isConnected) {
          submit.disabled = false;
          submit.textContent = label;
        }
      }
    });
  });

  panels.admins.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "copy-invite-link") {
      const value = state.revealedInvite?.url || "";
      const input = document.querySelector("#invite-link");
      if (input) {
        input.focus();
        input.select();
      }
      if (!value || !navigator.clipboard?.writeText) {
        setStatus(t("Select the link and copy it."));
        return;
      }
      navigator.clipboard.writeText(value).then(() => {
        setStatus(t("Link copied."));
      }).catch(() => {
        setStatus(t("Select the link and copy it."));
      });
      return;
    }
    if (!button.dataset.createInvite) return;
    guard(async () => {
      button.disabled = true;
      try {
        const created = await api(`/api/admin/admins/${button.dataset.createInvite}/invite`, {
          method: "POST",
          body: {},
        });
        state.revealedInvite = created;
        await loadAdmins();
        setStatus(t("Set-password link created. Copy it now."));
      } finally {
        if (button.isConnected) button.disabled = false;
      }
    });
  });

  panels.keys.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "copy-key") {
      const value = state.revealedKey?.token || "";
      const input = document.querySelector("#new-key-value");
      if (input) {
        input.focus();
        input.select();
      }
      if (!value || !navigator.clipboard?.writeText) return;
      navigator.clipboard.writeText(value).then(() => {
        setStatus(t("Copied. This key will not be shown again."));
      }).catch(() => {
        setStatus(t("Select the key and copy it. It will not be shown again."));
      });
      return;
    }
    if (!button.dataset.revokeKey) return;
    const label = button.dataset.revokeLabel || t("this key");
    const keyId = button.dataset.revokeKey;
    if (!window.confirm(t("Revoke {label}?", { label }))) return;
    guard(async () => {
      await api(`/api/admin/agent-tokens/${keyId}/revoke`, { method: "POST", body: {} });
      if (state.revealedKey?.id === keyId) state.revealedKey = null;
      await loadKeys();
      setStatus(t("Revoked {label}.", { label }));
    });
  });

  panels.records.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.id !== "retention-form") return;
    event.preventDefault();
    guard(async () => {
      const years = Number(new FormData(form).get("years"));
      const saved = await api("/api/admin/retention", { method: "POST", body: { years } });
      state.retention = saved;
      state.pendingDelete = null;
      renderRecords(saved);
      setStatus(t("Saved the retention period."));
    });
  });

  panels.records.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button || !state.retention) return;
    if (button.id === "retention-ask-all") {
      state.pendingDelete = { recordId: null };
      renderRecords(state.retention);
      return;
    }
    if (button.dataset.deleteRecord) {
      state.pendingDelete = { recordId: button.dataset.deleteRecord };
      renderRecords(state.retention);
      return;
    }
    if (button.id === "retention-cancel") {
      state.pendingDelete = null;
      renderRecords(state.retention);
      return;
    }
    if (button.id !== "retention-confirm") return;
    const body = deletionBody(state.pendingDelete, true);
    if (!body) return;
    guard(async () => {
      const result = await api("/api/admin/retention/delete", { method: "POST", body });
      state.pendingDelete = null;
      await loadRecords();
      const count = result.deleted;
      setStatus(
        count === 1
          ? t("Deleted {count} expired record.", { count })
          : t("Deleted {count} expired records.", { count }),
      );
    });
  });

  panels.phones.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button?.dataset.revokePasskey) return;
    const label = button.dataset.revokeLabel || "";
    const name = button.dataset.revokeName || "";
    if (!window.confirm(t("Revoke fingerprint login on {label} for {name}?", { label, name }))) return;
    guard(async () => {
      await api(`/api/admin/passkeys/${button.dataset.revokePasskey}/revoke`, { method: "POST", body: {} });
      await loadPhones();
      setStatus(t("Revoked {label}.", { label }));
    });
  });

  document.querySelector("#dash-passkey .passkey-enroll").addEventListener("click", () => {
    const card = document.querySelector("#dash-passkey");
    guard(async () => {
      paintPasskeyCard(card, { ready: false, busy: true });
      try {
        const result = await enrollPasskey((path, options) => api(path, options));
        rememberPasskeyId(result.device?.id || "");
        await refreshDashPasskey();
        if (state.tab === "phones") await loadPhones();
        setStatus(t("This phone is ready for fingerprint or face login."));
      } catch (error) {
        if (error?.redirect) throw error;
        paintPasskeyCard(card, { ready: false });
        card.querySelector(".passkey-status").textContent = translateError(
          error.message || "Could not turn on fingerprint or face login.",
        );
      }
    });
  });

  panels.roster.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    guard(async () => {
      if (form.id === "create-worker") {
        const data = formData(form);
        const workerBody = {
          name: data.name,
          username: data.username,
          pin: data.pin,
          companyId: data.companyId,
          active: data.active === "yes",
          phone: data.phone,
          email: data.email,
          address1: data.address1,
          address2: data.address2,
          city: data.city,
          state: data.state,
          zip: data.zip,
          trade: data.trade,
          tradeOther: data.tradeOther,
          tin: data.tin,
          businessName: data.businessName,
          taxClass: data.taxClass,
          emergencyName: data.emergencyName,
          emergencyRelationship: data.emergencyRelationship,
          emergencyPhone: data.emergencyPhone,
        };
        if (canEditRates()) workerBody.hourlyRate = data.hourlyRate;
        const created = await api("/api/admin/employees", {
          method: "POST",
          body: workerBody,
        });
        state.workerId = null;
        state.rosterView = "list";
        await loadRoster();
        setStatus(t("Added {name}.", { name: created.name }));
        return;
      }
      if (form.id === "worker-office-note" && state.workerId) {
        const saved = await api(`/api/admin/workers/${state.workerId}/note`, {
          method: "POST",
          body: { note: form.note.value },
        });
        await loadProfile(state.workerId);
        setStatus(`Saved the note for ${saved.name}.`);
        return;
      }
      if (form.id === "add-note" && state.workerId) {
        const data = formData(form);
        await api(`/api/admin/employees/${state.workerId}/notes`, {
          method: "POST",
          body: { body: data.body },
        });
        await loadProfile(state.workerId);
        setStatus("Added a note.");
        return;
      }
      if (form.id === "edit-worker-trade" && state.workerId) {
        const trade = tradeFromForm(form);
        await api(`/api/admin/employees/${state.workerId}/trade`, {
          method: "POST",
          body: trade,
        });
        await loadProfile(state.workerId);
        setStatus(t("Saved trade."));
        return;
      }
      if (form.id === "edit-worker-assignment" && state.workerId) {
        const data = formData(form);
        const placeBody = {
          companyId: data.companyId || "",
          projectId: data.projectId || "",
        };
        if (canEditRates()) placeBody.hourlyRate = data.hourlyRate;
        await api(`/api/admin/employees/${state.workerId}/place`, {
          method: "POST",
          body: placeBody,
        });
        await loadProfile(state.workerId);
        setStatus(t("Saved assignment."));
      }
    });
  });

  dash.addEventListener("click", (event) => {
    const open = event.target.closest("[data-open-worker]");
    if (!open) return;
    const panel = open.closest("[role='tabpanel']");
    let origin = state.tab;
    if (panel?.id === "panel-out") origin = "out";
    else if (panel?.id === "panel-activity") origin = "activity";
    else if (panel?.id === "panel-roster") origin = state.workerId ? state.returnTab : "roster";
    guard(async () => {
      setStatus("");
      await openWorker(open.dataset.openWorker, origin);
    });
  });

  panels.roster.addEventListener("click", (event) => {
    const docButton = event.target.closest("[data-view-document], [data-download-document]");
    if (docButton && state.workerId) {
      const opening = Boolean(docButton.dataset.viewDocument);
      const popup = opening ? window.open("about:blank", "_blank") : null;
      const documentId = docButton.dataset.viewDocument || docButton.dataset.downloadDocument;
      guard(async () => {
        try {
          const file = await fetchWorkerDocument(state.workerId, documentId, docButton.dataset.filename);
          if (opening && popup && !popup.closed) {
            const url = URL.createObjectURL(file.blob);
            popup.location.href = url;
            setTimeout(() => URL.revokeObjectURL(url), 120000);
            setStatus(`Opened ${file.filename}.`);
            return;
          }
          if (popup && !popup.closed) popup.close();
          saveBlob(file);
          setStatus(`Downloaded ${file.filename}.`);
        } catch (error) {
          if (popup && !popup.closed) popup.close();
          throw error;
        }
      });
      return;
    }
    if (event.target.closest("[data-open-worker]")) return;
    const button = event.target.closest("button");
    if (button?.dataset.deactivateWorker) {
      armConfirm(
        button,
        t("Deactivate {name}? They can no longer clock in.", { name: button.dataset.workerName }),
        "confirmDeactivate",
        button.dataset.deactivateWorker,
      );
      return;
    }
    if (button?.dataset.reactivateWorker) {
      armConfirm(
        button,
        t("Reactivate {name}? They can clock in again.", { name: button.dataset.workerName }),
        "confirmReactivate",
        button.dataset.reactivateWorker,
      );
      return;
    }
    if (button?.dataset.confirmDeactivate || button?.dataset.confirmReactivate) {
      const id = button.dataset.confirmDeactivate || button.dataset.confirmReactivate;
      const name = button.dataset.workerName;
      const reactivate = Boolean(button.dataset.confirmReactivate);
      guard(async () => {
        const result = await api(`/api/admin/employees/${id}/${reactivate ? "reactivate" : "deactivate"}`, {
          method: "POST",
          body: {},
        });
        await loadRoster();
        setStatus(
          reactivate
            ? t("Reactivated {name}. The new PIN is {pin}.", { name, pin: result.pin })
            : t("Deactivated {name}.", { name }),
        );
      });
      return;
    }
    if (button?.dataset.showW9Tin) {
      const slot = button.parentElement.querySelector(".w9-tin-reveal");
      guard(async () => {
        const result = await api(`/api/admin/employees/${button.dataset.showW9Tin}/w9-tin/reveal`, {
          method: "POST",
          body: {},
        });
        if (!slot) return;
        slot.hidden = false;
        slot.textContent = result.viewable ? result.tin : t(result.message || "This TIN could not be opened.");
      });
      return;
    }
    if (button?.dataset.showLast4) {
      const slot = button.parentElement.querySelector(".last4-reveal");
      guard(async () => {
        const result = await api(`/api/admin/employees/${button.dataset.showLast4}/ssn-last4/reveal`, {
          method: "POST",
          body: {},
        });
        if (!slot) return;
        slot.hidden = false;
        slot.textContent = result.viewable ? result.last4 : t(result.message || "No last 4 is on file.");
      });
      return;
    }
    if (button?.dataset.showWorkerPin) {
      const slot = button.parentElement.querySelector(".pin-reveal");
      guard(async () => {
        const result = await api(`/api/admin/employees/${button.dataset.showWorkerPin}/pin/reveal`, {
          method: "POST",
          body: {},
        });
        if (slot) showPinResult(slot, result);
      });
      return;
    }
    if (button?.dataset.saveWorkerPin) {
      const pin = button.parentElement.querySelector(".worker-reset-pin")?.value || "";
      if (!pin) {
        setError("PIN must be 6 to 8 digits.");
        return;
      }
      guard(async () => {
        await api(`/api/admin/employees/${button.dataset.saveWorkerPin}/pin`, {
          method: "POST",
          body: { pin },
        });
        setStatus(t("Saved the PIN for {name}.", { name: button.dataset.workerName }));
      });
      return;
    }
    if (button?.dataset.randomPin) return;
    if (event.target.closest("#roster-add")) {
      state.rosterView = "add";
      if (state.rosterPayload) renderAddEmployee(state.rosterPayload);
      else guard(async () => {
        await loadRoster();
        state.rosterView = "add";
        renderAddEmployee(state.rosterPayload);
      });
      return;
    }
    if (event.target.closest("#roster-add-back") || event.target.closest("#roster-add-cancel")) {
      state.rosterView = "list";
      if (state.rosterPayload) renderRosterList(state.rosterPayload);
      else guard(() => loadRoster());
      return;
    }
    if (!event.target.closest("#roster-back") || state.returnTab === "week") return;
    const tab = state.returnTab || "roster";
    guard(async () => {
      state.workerId = null;
      state.returnTab = null;
      setStatus("");
      if (tab === "roster") {
        state.rosterView = "list";
        await loadRoster();
      } else await showTab(tab);
    });
  });

  panels.activity.addEventListener("click", (event) => {
    const button = event.target.closest(".audit-toggle");
    if (!button) return;
    const raw = button.parentElement.querySelector(".audit-raw");
    const open = raw.hidden;
    raw.hidden = !open;
    button.textContent = open ? t("Hide details") : t("Show details");
    button.setAttribute("aria-expanded", open ? "true" : "false");
  });

  panels.companies.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form?.dataset?.workerLunch) return;
    event.preventDefault();
    const minutes = Number(form.minutes.value);
    guard(async () => {
      await api(`/api/admin/employees/${form.dataset.workerLunch}/lunch`, {
        method: "POST",
        body: { minutes },
      });
      await refreshOpenCompanyWorker();
      setStatus(t("Saved lunch."));
    });
  });

  panels.companies.addEventListener("click", (event) => {
    const toggle = event.target.closest("[data-worker-toggle]");
    if (toggle) {
      const row = toggle.closest(".worker-row");
      if (!row) return;
      guard(async () => {
        await toggleCompanyWorkerRow(row);
      });
      return;
    }
    const hoursButton = event.target.closest("button");
    if (hoursButton?.closest(".worker-drop")) {
      if (hoursButton.dataset.lunchOff) {
        guard(async () => {
          await api(`/api/admin/employees/${hoursButton.dataset.lunchOff}/lunch`, {
            method: "POST",
            body: { minutes: 0 },
          });
          await refreshOpenCompanyWorker();
          setStatus(t("Lunch is off."));
        });
        return;
      }
      if (hoursButton.dataset.companyHoursWeek) {
        const delta = hoursButton.dataset.companyHoursWeek === "prev" ? -7 : 7;
        const current = state.companyHoursWeek || snapToWeekEnding(new Date().toISOString().slice(0, 10));
        state.companyHoursWeek = addDays(current, delta);
        state.editingPunchId = null;
        guard(async () => {
          await refreshOpenCompanyWorker();
        });
        return;
      }
      if (hoursButton.dataset.openPunchEdit) {
        state.editingPunchId = hoursButton.dataset.openPunchEdit;
        guard(async () => {
          await refreshOpenCompanyWorker();
        });
        return;
      }
      if (hoursButton.dataset.cancelPunchEdit) {
        state.editingPunchId = null;
        guard(async () => {
          await refreshOpenCompanyWorker();
        });
        return;
      }
      if (hoursButton.dataset.editPunch) {
        const box = hoursButton.closest(".punch-edit");
        guard(async () => {
          const note = box.querySelector(".edit-note").value.trim();
          if (!note) {
            setError(t("Enter a note before saving the time change."));
            return;
          }
          await api(`/api/admin/punches/${hoursButton.dataset.editPunch}/edit`, {
            method: "POST",
            body: {
              clockInAt: punchWallToIso(box.querySelector(".edit-in")),
              clockOutAt: punchWallToIso(box.querySelector(".edit-out")),
              note,
            },
          });
          state.editingPunchId = null;
          await refreshOpenCompanyWorker();
          setStatus(t("Saved the time change."));
        });
        return;
      }
      if (hoursButton.dataset.clockOutPunch) {
        const box = hoursButton.closest(".punch-edit");
        guard(async () => {
          await api(`/api/admin/punches/${hoursButton.dataset.clockOutPunch}/clock-out`, {
            method: "POST",
            body: {
              clockOutAt: punchWallToIso(box.querySelector(".edit-out")),
              note: box.querySelector(".edit-note").value.trim(),
            },
          });
          state.editingPunchId = null;
          await refreshOpenCompanyWorker();
          setStatus(t("Clocked the worker out."));
        });
        return;
      }
    }
    const tab = event.target.closest("[data-company-tab]");
    if (tab) {
      state.companyTab = tab.dataset.companyTab;
      state.pendingCompanyDelete = null;
      state.pendingCompanyArchive = null;
      state.companyOpenWorker = null;
      state.editingPunchId = null;
      state.companyHoursWeek = "";
      if (state.companiesPayload && state.assignmentsPayload) {
        renderCompanies(state.companiesPayload, state.assignmentsPayload);
      } else {
        guard(async () => {
          await loadCompanies();
        });
      }
      return;
    }
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.findCoords) {
      const form = button.closest("form");
      guard(async () => {
        button.disabled = true;
        try {
          const found = await api("/api/admin/geocode", {
            method: "POST",
            body: {
              address: form.elements.address?.value || "",
              city: form.elements.city?.value || "",
            },
          });
          if (form.elements.siteLat) form.elements.siteLat.value = String(found.latitude);
          if (form.elements.siteLng) form.elements.siteLng.value = String(found.longitude);
          if (form.elements.geofenceRadiusFt && !String(form.elements.geofenceRadiusFt.value || "").trim()) {
            form.elements.geofenceRadiusFt.value = "500";
          }
          setStatus(t("Filled the site coordinates from that address."));
        } finally {
          if (button.isConnected) button.disabled = false;
        }
      });
      return;
    }
    if (button.dataset.archiveCompany) {
      state.pendingCompanyArchive = { id: button.dataset.archiveCompany };
      state.pendingCompanyDelete = null;
      if (state.companiesPayload && state.assignmentsPayload) {
        renderCompanies(state.companiesPayload, state.assignmentsPayload);
      }
      return;
    }
    if (button.dataset.cancelCompanyArchive) {
      state.pendingCompanyArchive = null;
      if (state.companiesPayload && state.assignmentsPayload) {
        renderCompanies(state.companiesPayload, state.assignmentsPayload);
      }
      return;
    }
    if (button.dataset.confirmCompanyArchive) {
      const id = button.dataset.confirmCompanyArchive;
      const name = button.dataset.companyName;
      guard(async () => {
        await api(`/api/admin/companies/${id}/archive`, { method: "POST", body: { confirm: true } });
        state.pendingCompanyArchive = null;
        if (state.companyTab === id) state.companyTab = null;
        await loadCompanies();
        setStatus(t("Archived {name}.", { name }));
      });
      return;
    }
    if (button.dataset.unarchiveCompany) {
      const id = button.dataset.unarchiveCompany;
      const name = button.dataset.companyName;
      guard(async () => {
        await api(`/api/admin/companies/${id}/unarchive`, { method: "POST", body: {} });
        if (state.companyTab === id) state.companyTab = null;
        await loadCompanies();
        setStatus(t("Unarchived {name}.", { name }));
      });
      return;
    }
    if (button.dataset.deleteCompany) {
      state.pendingCompanyDelete = { id: button.dataset.deleteCompany, step: 1 };
      state.pendingCompanyArchive = null;
      if (state.companiesPayload && state.assignmentsPayload) {
        renderCompanies(state.companiesPayload, state.assignmentsPayload);
      }
      return;
    }
    if (button.dataset.cancelCompanyDelete) {
      state.pendingCompanyDelete = null;
      if (state.companiesPayload && state.assignmentsPayload) {
        renderCompanies(state.companiesPayload, state.assignmentsPayload);
      }
      return;
    }
    if (button.dataset.confirmCompanyDelete) {
      state.pendingCompanyDelete = { id: button.dataset.confirmCompanyDelete, step: 2 };
      if (state.companiesPayload && state.assignmentsPayload) {
        renderCompanies(state.companiesPayload, state.assignmentsPayload);
      }
      return;
    }
    if (button.dataset.permanentDeleteCompany) {
      const id = button.dataset.permanentDeleteCompany;
      const name = button.dataset.companyName;
      guard(async () => {
        await api(`/api/admin/companies/${id}/delete`, { method: "POST", body: { confirm: true } });
        state.pendingCompanyDelete = null;
        if (state.companyTab === id) state.companyTab = null;
        await loadCompanies();
        setStatus(t("Deleted {name}.", { name }));
      });
      return;
    }
    if (button.dataset.editCompanyWorker) {
      guard(async () => {
        await openWorker(button.dataset.editCompanyWorker, "companies");
      });
      return;
    }
    if (button.dataset.removeCompanyWorker) {
      guard(async () => {
        await api(`/api/admin/employees/${button.dataset.removeCompanyWorker}/place`, {
          method: "POST",
          body: { companyId: "", projectId: "" },
        });
        await loadCompanies();
        setStatus(t("Removed {name} from this company.", { name: button.dataset.workerName }));
      });
      return;
    }
    if (button.dataset.deactivateSite) {
      armConfirm(
        button,
        t("Deactivate {name}? It will no longer appear for crews or new assignments. Hours and timesheets stay.", {
          name: button.dataset.deactivateName,
        }),
        "confirmDeactivateSite",
        button.dataset.deactivateSite,
      );
      return;
    }
    if (button.dataset.confirmDeactivateSite) {
      const id = button.dataset.confirmDeactivateSite;
      const name = button.dataset.deactivateName;
      guard(async () => {
        await api(`/api/admin/projects/${id}/deactivate`, { method: "POST", body: {} });
        await loadCompanies();
        setStatus(t("Deactivated job site {name}.", { name }));
      });
      return;
    }
    if (button.dataset.addRate) {
      button.closest("form")?.querySelector(".bill-rates")?.append(billRateRow());
      return;
    }
    if (button.dataset.removeRate) {
      button.closest(".proposal-rate")?.remove();
      return;
    }
    if (button.dataset.openProposal || button.dataset.downloadProposal) {
      if (state.busy) return;
      const companyId = button.dataset.companyId;
      const proposalId = button.dataset.openProposal || button.dataset.downloadProposal;
      const opening = Boolean(button.dataset.openProposal);
      const popup = opening ? window.open("about:blank", "_blank") : null;
      guard(async () => {
        try {
          const file = await fetchProposal(companyId, proposalId, button.dataset.proposalName);
          if (opening && popup && !popup.closed) {
            const url = URL.createObjectURL(file.blob);
            popup.location.href = url;
            setTimeout(() => URL.revokeObjectURL(url), 120000);
            setStatus(t("Opened {filename}.", { filename: file.filename }));
            return;
          }
          if (popup && !popup.closed) popup.close();
          saveBlob(file);
          setStatus(t("Downloaded {filename}.", { filename: file.filename }));
        } catch (error) {
          if (popup && !popup.closed) popup.close();
          throw error;
        }
      });
      return;
    }
    if (button.dataset.openAttachment || button.dataset.downloadAttachment) {
      if (state.busy) return;
      const companyId = button.dataset.companyId;
      const attachmentId = button.dataset.openAttachment || button.dataset.downloadAttachment;
      const opening = Boolean(button.dataset.openAttachment);
      const popup = opening ? window.open("about:blank", "_blank") : null;
      guard(async () => {
        try {
          const file = await fetchAttachment(companyId, attachmentId, button.dataset.filename);
          if (opening && popup && !popup.closed) {
            const url = URL.createObjectURL(file.blob);
            popup.location.href = url;
            setTimeout(() => URL.revokeObjectURL(url), 120000);
            setStatus(`Opened ${file.filename}.`);
            return;
          }
          if (popup && !popup.closed) popup.close();
          saveBlob(file);
          setStatus(`Downloaded ${file.filename}.`);
        } catch (error) {
          if (popup && !popup.closed) popup.close();
          throw error;
        }
      });
      return;
    }
    const card = button.closest("[data-company-id], [data-company-name]");
    if (button.dataset.edit && card) {
      card.querySelector(".company-view").hidden = true;
      card.querySelector(".company-edit").hidden = false;
      return;
    }
    if (button.dataset.cancelEdit && card) {
      card.querySelector(".company-view").hidden = false;
      card.querySelector(".company-edit").hidden = true;
      return;
    }
    if (button.dataset.moveProject) {
      const site = button.closest("[data-site-id]");
      const companyId = site.querySelector(".move-company").value || null;
      guard(async () => {
        await api(`/api/admin/projects/${button.dataset.moveProject}/company`, {
          method: "POST",
          body: { companyId },
        });
        await loadCompanies();
        setStatus(t("Moved the job site."));
      });
      return;
    }
    if (button.dataset.addForeman && card) {
      const name = card.querySelector(".foreman-name-input").value;
      const pin = card.querySelector(".foreman-pin").value;
      if (!pin) {
        setError("PIN must be 6 to 8 digits.");
        return;
      }
      guard(async () => {
        const added = await api(`/api/admin/companies/${button.dataset.addForeman}/foremen`, {
          method: "POST",
          body: { name, pin },
        });
        await loadCompanies();
        setStatus(t("Added foreman {name}.", { name: added.name }));
      });
      return;
    }
    if (button.dataset.removeProposal) {
      button.before(el("p", "hint confirm-copy", t("Remove {filename}?", { filename: button.dataset.proposalName || "" })));
      button.textContent = t("Confirm");
      button.dataset.confirmRemoveProposal = button.dataset.removeProposal;
      delete button.dataset.removeProposal;
      return;
    }
    if (button.dataset.confirmRemoveProposal && card) {
      const proposalId = button.dataset.confirmRemoveProposal;
      const filename = button.dataset.proposalName || "";
      guard(async () => {
        await api(`/api/admin/companies/${card.dataset.companyId}/proposals/${proposalId}/remove`, {
          method: "POST",
          body: {},
        });
        await loadCompanies();
        setStatus(t("Removed proposal {filename}.", { filename }));
      });
      return;
    }
    if (button.dataset.showForemanPin && card) {
      const slot = button.closest(".foreman-row")?.nextElementSibling;
      guard(async () => {
        const result = await api(
          `/api/admin/companies/${card.dataset.companyId}/foremen/${button.dataset.showForemanPin}/pin/reveal`,
          { method: "POST", body: {} },
        );
        if (slot?.classList.contains("pin-reveal")) showPinResult(slot, result);
      });
      return;
    }
    if (button.dataset.saveForemanPin && card) {
      const pin = button.parentElement.querySelector(".foreman-reset-pin")?.value || "";
      if (!pin) {
        setError("PIN must be 6 to 8 digits.");
        return;
      }
      guard(async () => {
        const saved = await api(
          `/api/admin/companies/${card.dataset.companyId}/foremen/${button.dataset.saveForemanPin}/pin`,
          { method: "POST", body: { pin } },
        );
        await loadCompanies();
        setStatus(t("Saved the PIN for {name}. The new PIN is {pin}.", { name: saved.name, pin: saved.pin }));
      });
      return;
    }
    if (button.dataset.reactivateForeman && card) {
      guard(async () => {
        const revived = await api(
          `/api/admin/companies/${card.dataset.companyId}/foremen/${button.dataset.reactivateForeman}/reactivate`,
          { method: "POST", body: {} },
        );
        await loadCompanies();
        setStatus(t("Reactivated {name}. The new PIN is {pin}.", { name: revived.name, pin: revived.pin }));
      });
      return;
    }
    if (button.dataset.showCompanyPin && card) {
      const slot = button.nextElementSibling;
      guard(async () => {
        const result = await api(`/api/admin/companies/${button.dataset.showCompanyPin}/portal/pin/reveal`, {
          method: "POST",
          body: {},
        });
        if (slot?.classList.contains("pin-reveal")) showPinResult(slot, result);
      });
      return;
    }
    if (button.dataset.removeForeman && card) {
      const foremanName = button.dataset.foremanName || "";
      if (!window.confirm(t("Remove {name}?", { name: foremanName }))) return;
      const foremanId = button.dataset.removeForeman;
      guard(async () => {
        await api(`/api/admin/companies/${card.dataset.companyId}/foremen/${foremanId}/remove`, {
          method: "POST",
          body: {},
        });
        await loadCompanies();
        setStatus(t("Removed foreman {name}.", { name: foremanName }));
      });
      return;
    }
    if (button.dataset.savePortal && card) {
      const username = card.querySelector(".portal-username").value;
      const pin = card.querySelector(".portal-pin").value;
      const active = card.querySelector(".portal-active").value === "yes";
      if (!active && pin) {
        setError("Login is off; turn Login on to save this PIN.");
        return;
      }
      guard(async () => {
        const saved = await api(`/api/admin/companies/${button.dataset.savePortal}/portal`, {
          method: "POST",
          body: { username, pin, active },
        });
        await loadCompanies();
        setStatus(
          saved.pin
            ? t("Saved the company login for {name}. The new PIN is {pin}.", {
                name: card.dataset.companyName,
                pin: saved.pin,
              })
            : t("Saved the company login for {name}.", { name: card.dataset.companyName }),
        );
      });
      return;
    }
    if (button.dataset.saveCompanyOwner && card) {
      const ownerId = card.querySelector(".company-owner").value;
      if (!ownerId) {
        setError("Choose an owner.");
        return;
      }
      guard(async () => {
        await api(`/api/admin/companies/${button.dataset.saveCompanyOwner}/owner`, {
          method: "POST",
          body: { ownerId },
        });
        await loadCompanies();
        setStatus(t("Updated the company owner."));
      });
      return;
    }
    if (button.dataset.saveAssignment) {
      const block = button.closest("[data-worker-id]");
      const projectId = block.querySelector(".assign-project").value || null;
      const foreman = block.querySelector(".assign-foreman").value;
      const inHouseForeman = block.querySelector(".assign-in-house").checked;
      guard(async () => {
        await api(`/api/admin/employees/${button.dataset.saveAssignment}/assignment`, {
          method: "POST",
          body: { projectId, foreman, inHouseForeman },
        });
        await loadCompanies();
        setStatus(t("Saved assignment for {name}.", { name: block.dataset.workerName }));
      });
      return;
    }
    if (button.dataset.saveProjectOwner) {
      const site = button.closest("[data-site-id]");
      const ownerId = site.querySelector(".site-owner").value;
      if (!ownerId) {
        setError("Choose an owner.");
        return;
      }
      guard(async () => {
        await api(`/api/admin/projects/${button.dataset.saveProjectOwner}/owner`, {
          method: "POST",
          body: { ownerId },
        });
        await loadCompanies();
        setStatus(t("Updated the job site owner."));
      });
    }
  });

  panels.out.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const box = button.closest(".punch-edit") || button.closest(".punch") || button.closest(".worker");
    if (button.dataset.editPunch) {
      const note = box.querySelector(".edit-note").value.trim();
      if (!note) {
        setError(t("Enter a note before saving the time change."));
        return;
      }
      guard(async () => {
        await api(`/api/admin/punches/${button.dataset.editPunch}/edit`, {
          method: "POST",
          body: {
            clockInAt: punchWallToIso(box.querySelector(".edit-in")),
            clockOutAt: punchWallToIso(box.querySelector(".edit-out")),
            note,
          },
        });
        await loadOut();
        setStatus(t("Saved the time change."));
      });
      return;
    }
    if (button.dataset.clockOutPunch) {
      guard(async () => {
        await api(`/api/admin/punches/${button.dataset.clockOutPunch}/clock-out`, {
          method: "POST",
          body: {
            clockOutAt: punchWallToIso(box.querySelector(".edit-out")),
            note: box.querySelector(".edit-note").value.trim(),
          },
        });
        await loadOut();
        setStatus(t("Clocked the worker out."));
        return;
      });
    }
  });

  panels.out.addEventListener("submit", (event) => {
    const form = event.target;
    if (form.id !== "add-missed-punch") return;
    event.preventDefault();
    const data = formData(form);
    guard(async () => {
      await api("/api/admin/punches", {
        method: "POST",
        body: {
          employeeId: data.employeeId,
          projectId: data.projectId || undefined,
          clockInAt: chicagoWallToIso(data.clockInAt, missedPunchTimeZone(form)),
          clockOutAt: chicagoWallToIso(data.clockOutAt, missedPunchTimeZone(form)),
          note: data.note || "",
        },
      });
      await loadOut();
      setStatus(t("Added the missed punch."));
    });
  });

  panels.mailbox.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const card = button.closest("[data-mailbox-id]");
    const error = card?.querySelector(".form-error");
    if (button.dataset.openWeek) {
      guard(async () => {
        const result = await api(`/api/admin/mailbox/${button.dataset.openWeek}/open`, { method: "POST", body: {} });
        location.assign(`/?weekEnding=${encodeURIComponent(result.weekEnding)}`);
      });
      return;
    }
    if (button.dataset.handle) {
      guard(async () => {
        await api(`/api/admin/mailbox/${button.dataset.handle}/handled`, { method: "POST", body: {} });
        await loadMailbox();
        setStatus(t("Marked handled."));
      });
      return;
    }
    const punch = button.closest(".punch");
    if (button.dataset.correctPunch) {
      const reason = punch.querySelector(".correct-reason").value.trim();
      if (!reason) {
        if (error) {
          error.hidden = false;
          error.textContent = t("Enter a reason before fixing the hours.");
        }
        return;
      }
      if (error) error.hidden = true;
      button.dataset.confirmPunch = button.dataset.correctPunch;
      delete button.dataset.correctPunch;
      button.textContent = t("Confirm");
      return;
    }
    if (button.dataset.confirmPunch) {
      const reason = punch.querySelector(".correct-reason").value.trim();
      if (!reason) {
        if (error) {
          error.hidden = false;
          error.textContent = t("Enter a reason before fixing the hours.");
        }
        return;
      }
      guard(async () => {
        await api(`/api/admin/punches/${button.dataset.confirmPunch}/correct`, {
          method: "POST",
          body: {
            clockInAt: chicagoWallToIso(
              punch.querySelector(".correct-in").value,
              punch.querySelector(".correct-in").dataset.timeZone,
            ),
            clockOutAt: chicagoWallToIso(
              punch.querySelector(".correct-out").value,
              punch.querySelector(".correct-out").dataset.timeZone,
            ),
            reason,
          },
        });
        await loadMailbox();
        setStatus(t("The office changed these hours. A new signature is needed."));
      });
    }
  });

  document.querySelector("#create-invoice").addEventListener("click", () => {
    guard(async () => {
      try {
        await loadInvoice();
      } catch (error) {
        if (error?.redirect) throw error;
        setError(translateError(error.message) || t("Request failed."));
      }
    });
  });

  document.querySelector("#download-csv").addEventListener("click", () => {
    guard(async () => {
      try {
        await downloadCsv();
      } catch (error) {
        if (error?.redirect) throw error;
        setError(translateError(error.message) || t("Could not download the CSV."));
      }
    });
  });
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

function fillCompanies(choices, selected) {
  const select = document.querySelector("#invoice-company");
  select.replaceChildren();
  const all = document.createElement("option");
  all.value = "";
  all.textContent = t("All companies");
  select.append(all);
  for (const company of choices) {
    const option = document.createElement("option");
    option.value = company.id;
    option.textContent = company.name;
    select.append(option);
  }
  const wanted = selected || "";
  select.value = [...select.options].some((option) => option.value === wanted) ? wanted : "";
}

function paintInvoice(payload) {
  state.invoice = payload;
  const weekInput = document.querySelector("#invoice-week");
  weekInput.value = payload.weekEnding;
  document.querySelector("#invoice-week-help").textContent = isFriday(payload.weekEnding)
    ? t("Saturday {start} through Friday {end}.", {
        start: formatCalendar(payload.weekStart),
        end: formatCalendar(payload.weekEnding),
      })
    : t("Monday {start} through Sunday {end}.", {
        start: formatCalendar(payload.weekStart),
        end: formatCalendar(payload.weekEnding),
      });
  fillCompanies(payload.companyChoices, payload.companyId || "");
  renderInvoice(document.querySelector("#invoice-view"), payload);
  const download = document.querySelector("#download-csv");
  download.hidden = false;
  download.dataset.weekEnding = payload.weekEnding;
  download.dataset.companyId = payload.companyId || "";
}

async function loadInvoice() {
  const weekInput = document.querySelector("#invoice-week");
  if (weekInput.value && isValidISODate(weekInput.value)) {
    const snapped = snapToWeekEnding(weekInput.value);
    if (snapped) weekInput.value = snapped;
  }
  const params = new URLSearchParams();
  if (weekInput.value) params.set("weekEnding", weekInput.value);
  const companyId = document.querySelector("#invoice-company").value;
  if (companyId) params.set("companyId", companyId);
  paintInvoice(await api(`/api/admin/invoice?${params}`));
}

async function fetchProposal(companyId, proposalId, fallbackName) {
  const response = await fetch(`/api/admin/companies/${companyId}/proposals/${proposalId}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  if (response.status === 401) {
    showAdminLogin();
    const error = new Error("Login required.");
    error.redirect = true;
    throw error;
  }
  if (response.status === 403) {
    goCrew();
    const error = new Error("Not allowed.");
    error.redirect = true;
    throw error;
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || t("That proposal was not found."));
  }
  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get("Content-Disposition"), fallbackName),
  };
}

async function downloadCsv() {
  const button = document.querySelector("#download-csv");
  const params = new URLSearchParams();
  if (button.dataset.weekEnding) params.set("weekEnding", button.dataset.weekEnding);
  if (button.dataset.companyId) params.set("companyId", button.dataset.companyId);
  const response = await fetch(`/api/admin/invoice.csv?${params}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  if (response.status === 401) {
    showAdminLogin(t("Login required."));
    const error = new Error(t("Login required."));
    error.redirect = true;
    throw error;
  }
  if (response.status === 403) {
    const data = await response.json().catch(() => ({}));
    if (data.error === "Super admin access required.") {
      throw new Error(data.error);
    }
    goCrew();
    const error = new Error(t("Not allowed."));
    error.redirect = true;
    throw error;
  }
  const type = response.headers.get("content-type") || "";
  if (!response.ok || !type.includes("text/csv")) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || t("Could not download the CSV."));
  }
  const blob = await response.blob();
  const match = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "");
  const filename = match?.[1] || `airmazterz-week-${button.dataset.weekEnding || "export"}.csv`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function enterDashboard(me) {
  state.me = me;
  applyRoleNav();
  who.textContent = me.name;
  if (navWho) navWho.textContent = me.name;
  const whoMobile = document.querySelector("#who-mobile");
  if (whoMobile) whoMobile.textContent = me.name;
  document.querySelector("#admin-login").hidden = true;
  gate.hidden = true;
  dash.hidden = false;
  if (!state.bound) {
    bind();
    state.bound = true;
    onLanguageChange(() => {
      if (!state.me) return;
      who.textContent = state.me.name;
      if (navWho) navWho.textContent = state.me.name;
      const whoMobile = document.querySelector("#who-mobile");
      if (whoMobile) whoMobile.textContent = state.me.name;
      paintPasskeyCard(document.querySelector("#dash-passkey"), { ready: state.passkeyReady });
      setStatus("");
      setError("");
      if (state.invoice) paintInvoice(state.invoice);
      if (state.pendingApprovals) paintPendingApprovals(state.pendingApprovals);
      guard(async () => {
        await refreshDashPasskey();
        await showTab(state.tab);
      });
    });
  }
  const fromHash = workerFromHash();
  try {
    await refreshDashPasskey();
    await loadPendingApprovals();
    await loadMailboxBadge();
    if (!state.pendingTimer) {
      state.pendingTimer = setInterval(() => {
        if (dash.hidden) return;
        loadPendingApprovals().catch(() => {});
      }, REFRESH_MS);
    }
    if (fromHash) await openWorker(fromHash, "week");
    else if (location.hash === "#invoice") await showTab("invoice");
    else await showTab(state.tab || "out");
  } catch (error) {
    if (!error?.redirect) {
      if (fromHash) {
        try {
          await showTab("out");
        } catch {
          /* the error below is enough */
        }
      }
      setError(error.message || "Could not load the dashboard.");
    }
  }
}

async function acceptAdminSession(data) {
  if (!data?.token || !isOfficeAdmin(data.employee?.role)) {
    if (data?.token) {
      state.token = data.token;
      sessionStorage.setItem(TOKEN_KEY, data.token);
    }
    goCrew();
    return;
  }
  state.token = data.token;
  sessionStorage.setItem(TOKEN_KEY, data.token);
  const password = document.querySelector("#admin-password");
  if (password) password.value = "";
  await enterDashboard(data.employee);
}

async function onAdminPasswordLogin(event) {
  event.preventDefault();
  const form = event.target;
  const submit = document.querySelector("#admin-login-submit");
  const err = document.querySelector("#admin-login-error");
  err.hidden = true;
  submit.disabled = true;
  submit.textContent = t("Logging in…");
  try {
    const response = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: form.username.value.trim(),
        pin: form.password.value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      err.hidden = false;
      err.textContent = translateError(data.error || "Login failed.");
      submit.disabled = false;
      submit.textContent = t("Log in");
      return;
    }
    await acceptAdminSession(data);
  } catch (error) {
    if (error?.redirect) return;
    err.hidden = false;
    err.textContent = translateError(error.message || "Login failed.");
    submit.disabled = false;
    submit.textContent = t("Log in");
  }
}

async function onAdminPasskeyLogin() {
  const button = document.querySelector("#admin-passkey-login");
  const err = document.querySelector("#admin-login-error");
  err.hidden = true;
  button.disabled = true;
  button.textContent = t("Checking fingerprint…");
  try {
    await acceptAdminSession(await signInWithPasskey());
  } catch (error) {
    if (error?.redirect) return;
    err.hidden = false;
    err.textContent = translateError(error.message || "Fingerprint or face login failed. Use your name and PIN or password.");
    button.disabled = false;
    button.textContent = t("Sign in with fingerprint or face");
  }
}

function bindLogin() {
  document.querySelector("#admin-login-form").addEventListener("submit", onAdminPasswordLogin);
  document.querySelector("#admin-passkey-login").addEventListener("click", onAdminPasskeyLogin);
  showPasskeyLogin(document.querySelector("#admin-passkey-login"));
}

async function boot() {
  bindLogin();
  if (!state.token) {
    showAdminLogin("");
    return;
  }
  let me;
  try {
    me = await api("/api/me");
  } catch (error) {
    if (!error?.redirect) showAdminLogin(error.message || "Login required.");
    return;
  }
  if (!me || !isOfficeAdmin(me.role)) {
    goCrew();
    return;
  }
  await enterDashboard(me);
}

window.addEventListener("hashchange", () => {
  if (!state.me || dash.hidden) return;
  if (location.hash === "#invoice") {
    guard(() => showTab("invoice"));
  }
});

function workerFromHash() {
  const match = /^#worker=([^&]+)$/.exec(location.hash);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return "";
  }
}

boot();
