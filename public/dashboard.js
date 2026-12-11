import { activitySummary, nameIndex, redactRecord } from "./activity-text.js";
import { formatMoney, invoiceFigures } from "./shared/invoice-table.js";
import { PAYMENT_TERMS } from "./shared/payment-terms.js";
import { isValidISODate, snapToSunday } from "./shared/dates.js";

const TOKEN_KEY = "airmazterz.session";
const REFRESH_MS = 60_000;

const gate = document.querySelector("#gate");
const dash = document.querySelector("#dash");
const who = document.querySelector("#who");
const scopeSwitch = document.querySelector("#scope-switch");
const dashError = document.querySelector("#dash-error");
const dashStatus = document.querySelector("#dash-status");
const panels = {
  out: document.querySelector("#panel-out"),
  companies: document.querySelector("#panel-companies"),
  activity: document.querySelector("#panel-activity"),
  password: document.querySelector("#panel-password"),
};

const TABS = ["out", "companies", "activity", "password"];

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  me: null,
  tab: "out",
  scope: "mine",
  timer: null,
  busy: false,
  invoiceWeek: "",
};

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

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

function ownerText(owner) {
  if (!owner) return "No owner yet";
  return owner.username ? `${owner.name} (${owner.username})` : owner.name;
}

function setError(message) {
  dashError.hidden = !message;
  dashError.textContent = message || "";
}

function setStatus(message) {
  dashStatus.textContent = message || "";
}

function leave() {
  if (state.timer) clearInterval(state.timer);
  state.timer = null;
  location.replace("/");
}

async function api(path, { method = "GET", body } = {}) {
  const headers = { Authorization: `Bearer ${state.token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 || response.status === 403) {
    leave();
    const error = new Error(data.error || "Not allowed.");
    error.redirect = true;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data.error || "Request failed.");
    error.issues = Array.isArray(data.issues) ? data.issues : [];
    throw error;
  }
  return data;
}

function errorText(error) {
  const issues = Array.isArray(error?.issues) ? error.issues : [];
  if (!issues.length) return error?.message || "Something went wrong.";
  return [error.message, ...issues].join("\n");
}

async function guard(work) {
  if (state.busy) return;
  state.busy = true;
  setError("");
  try {
    await work();
  } catch (error) {
    if (!error?.redirect) setError(errorText(error));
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

function renderOut(payload) {
  panels.out.replaceChildren();
  const meta = el("p", "hint");
  const bits = [
    payload.scope === "mine" ? "Mine" : "All",
    `${payload.openCount} clocked in`,
    `Updated ${payload.asOfCentral}`,
    "Refreshes every 60 seconds.",
  ];
  if (payload.longCount > 0) {
    bits.splice(2, 0, `${payload.longCount} open more than 12 hours`);
  }
  meta.textContent = bits.join(" · ");
  const columns = el("div", "dash-columns");
  if (!payload.groups.length) {
    columns.append(el("p", "empty-copy", "Nobody is clocked in."));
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
        if (worker.longShift) person.dataset.longShift = "true";
        person.append(el("h3", null, worker.name));
        person.append(el("p", null, `In ${worker.clockInCentral}`));
        person.append(el("p", "hours", `${formatHours(worker.hoursSoFar)} hours so far`));
        if (worker.longShift) person.append(el("p", "shift-flag", "Open more than 12 hours"));
        if (worker.location?.mapUrl) {
          const link = el("a", "map-link", "Map");
          link.href = worker.location.mapUrl;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          person.append(link);
        } else {
          person.append(el("p", "no-location", "no location"));
        }
        block.append(person);
      }
      card.append(block);
    }
    columns.append(card);
  }
  panels.out.append(meta, columns);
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
      label: `${current.name} (${current.username}) inactive`,
    });
  }
  if (!current) choices.unshift({ value: "", label: "Choose an admin" });
  return choices;
}

function renderSite(site, companyId, payload) {
  const block = el("div", "site");
  block.dataset.siteId = site.id;
  block.dataset.siteName = site.name;
  block.append(el("h3", null, site.name));
  block.append(el("p", "hint", site.active ? "Active job site" : "Inactive job site"));
  block.append(el("p", "detail", `Owner: ${ownerText(site.owner)}`));

  const move = el("div", "dash-pair");
  const moveSelect = selectEl(
    [{ value: "", label: "Unassigned" }, ...payload.allCompanies.map((company) => ({ value: company.id, label: company.name }))],
    companyId || "",
  );
  moveSelect.className = "move-company";
  const moveButton = el("button", "primary-dark", "Move");
  moveButton.type = "button";
  moveButton.dataset.moveProject = site.id;
  move.append(field("Company", moveSelect), moveButton);

  const owner = el("div", "dash-pair");
  const ownerSelect = selectEl(ownerChoices(payload.admins, site.owner), site.owner?.id || "");
  ownerSelect.className = "site-owner";
  const ownerButton = el("button", "ghost", "Save owner");
  ownerButton.type = "button";
  ownerButton.dataset.saveProjectOwner = site.id;
  owner.append(field("Owner", ownerSelect), ownerButton);

  block.append(move, owner);

  const rate = document.createElement("input");
  rate.type = "text";
  rate.inputMode = "decimal";
  rate.autocomplete = "off";
  rate.maxLength = 8;
  rate.className = "site-bill-rate";
  rate.value = site.billRate == null ? "" : String(site.billRate);
  rate.placeholder = "Company rate";
  const rateButton = el("button", "ghost", "Save rate");
  rateButton.type = "button";
  rateButton.dataset.saveProjectRate = site.id;
  const ratePair = el("div", "dash-pair");
  ratePair.append(field("Bill rate override ($/hr)", rate), rateButton);
  block.append(ratePair);
  block.append(el("p", "hint", "Optional. Leave blank to use the company bill rate. Invoices use this hourly rate only."));
  if (site.needsBillRate) block.append(el("p", "rate-flag", "Set a bill rate"));
  return block;
}

function renderCompanyCard(company, payload) {
  const card = el("article", "card company-card");
  card.dataset.companyId = company.id;
  card.dataset.companyName = company.name;

  const view = el("div", "company-view");
  view.append(el("h2", null, company.name));
  const badge = el("p", company.active ? "badge" : "badge off", company.active ? "Active" : "Inactive");
  view.append(badge);
  view.append(detailLine("Contact", company.contactName));
  view.append(detailLine("Phone", company.phone));
  view.append(detailLine("City", company.city));
  view.append(detailLine("Address", company.address));
  view.append(detailLine("Owner", ownerText(company.owner)));
  view.append(
    detailLine("Bill rate", company.billRate == null ? "No bill rate" : `${formatMoney(company.billRate)} per hour`),
  );
  if (company.needsBillRate) view.append(el("p", "rate-flag", "Set a bill rate"));
  const edit = el("button", "ghost edit-button", "Edit");
  edit.type = "button";
  edit.dataset.edit = "1";
  view.append(edit);

  const ownerPair = el("div", "dash-pair");
  const ownerSelect = selectEl(ownerChoices(payload.admins, company.owner), company.owner.id);
  ownerSelect.className = "company-owner";
  const ownerButton = el("button", "ghost", "Save owner");
  ownerButton.type = "button";
  ownerButton.dataset.saveCompanyOwner = company.id;
  ownerPair.append(field("Change owner", ownerSelect), ownerButton);
  view.append(ownerPair);

  const rate = document.createElement("input");
  rate.type = "text";
  rate.inputMode = "decimal";
  rate.autocomplete = "off";
  rate.maxLength = 8;
  rate.className = "company-bill-rate";
  rate.value = company.billRate == null ? "" : String(company.billRate);
  rate.placeholder = "No bill rate";
  const rateButton = el("button", "primary-dark", "Save rate");
  rateButton.type = "button";
  rateButton.dataset.saveCompanyRate = company.id;
  const ratePair = el("div", "dash-pair");
  ratePair.append(field("Bill rate ($/hr)", rate), rateButton);
  view.append(ratePair);

  if (company.sites.length === 0) view.append(el("p", "hint", "No job sites yet."));
  for (const site of company.sites) view.append(renderSite(site, company.id, payload));
  view.append(renderInvoices(company));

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
  const active = selectEl(
    [
      { value: "yes", label: "Active" },
      { value: "no", label: "Inactive" },
    ],
    company.active ? "yes" : "no",
  );
  active.name = "active";
  form.append(
    field("Company name", name, "span-2"),
    field("Contact name", contact),
    field("Phone", phone),
    field("City", city),
    field("Address", address),
    field("Active", active),
  );
  const actions = el("div", "dash-actions span-2");
  const save = el("button", "primary-dark", "Save changes");
  save.type = "submit";
  const cancel = el("button", "ghost", "Cancel");
  cancel.type = "button";
  cancel.dataset.cancelEdit = "1";
  actions.append(save, cancel);
  form.append(actions);

  card.append(view, form);
  return card;
}

function renderInvoices(company) {
  const block = el("div", "invoice-block");
  block.append(el("h3", null, "Invoices"));
  if (!company.invoices.length) {
    block.append(el("p", "hint", "No invoices yet."));
    return block;
  }
  for (const invoice of company.invoices) {
    const card = el("article", "worker");
    card.dataset.invoiceId = invoice.id;
    card.dataset.status = invoice.status;
    card.append(el("h3", null, `${invoice.number} · week ending ${invoice.weekEnding}`));
    const badge = el("p", invoice.status === "paid" ? "badge" : "badge off", invoice.statusLabel);
    if (invoice.status === "payment_submitted") badge.className = "badge warn";
    card.append(badge);
    if (invoice.needsBillRate) card.append(el("p", "rate-flag", "Set a bill rate"));
    card.append(invoiceFigures(invoice));
    card.append(el("p", "payment-terms", PAYMENT_TERMS));
    if (invoice.payment) {
      card.append(
        el(
          "p",
          "detail",
          `Payment notice: ${invoice.payment.methodLabel} ${formatMoney(invoice.payment.amount)} · ${invoice.payment.reference} · ${invoice.payment.date}`,
        ),
      );
    }
    const actions = el("div", "dash-actions");
    if (invoice.status === "draft") {
      const ready = el("button", "primary-dark", "Mark ready");
      ready.type = "button";
      ready.dataset.readyInvoice = invoice.id;
      actions.append(ready);
    }
    if (invoice.status === "ready") {
      const send = el("button", "primary-dark", "Send Invoice");
      send.type = "button";
      send.dataset.sendInvoice = invoice.id;
      actions.append(send);
    }
    if (invoice.status === "payment_submitted") {
      const confirm = el("button", "primary-dark", "Confirm received");
      confirm.type = "button";
      confirm.dataset.confirmInvoice = invoice.id;
      actions.append(confirm);
    }
    const print = el("a", "ghost", "Printable invoice");
    print.href = `/admin/invoices/${invoice.id}`;
    actions.append(print);
    card.append(actions);
    block.append(card);
  }
  return block;
}

function localToday() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function renderCompanies(payload) {
  panels.companies.replaceChildren();
  const intro = el(
    "p",
    "hint",
    payload.scope === "mine" ? "Mine · companies and job sites you own." : "All · every company and job site.",
  );
  const columns = el("div", "dash-columns");
  const createCard = el("section", "card span-2");
  createCard.append(el("h2", null, "New company"));
  const form = el("form", "dash-form");
  form.id = "create-company";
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
  const city = document.createElement("input");
  city.name = "city";
  city.maxLength = 80;
  city.autocomplete = "off";
  const address = document.createElement("input");
  address.name = "address";
  address.maxLength = 200;
  address.autocomplete = "off";
  const owner = selectEl(ownerChoices(payload.admins, null).filter((choice) => choice.value), state.me.id);
  owner.name = "ownerId";
  owner.required = true;
  const active = selectEl(
    [
      { value: "yes", label: "Active" },
      { value: "no", label: "Inactive" },
    ],
    "yes",
  );
  active.name = "active";
  const submit = el("button", "primary-dark span-2", "Create company");
  submit.type = "submit";
  form.append(
    field("Company name", name, "span-2"),
    field("Contact name", contact),
    field("Phone", phone),
    field("City", city),
    field("Address", address),
    field("Owner", owner),
    field("Active", active),
    submit,
  );
  createCard.append(form);
  columns.append(createCard);

  if (!state.invoiceWeek) state.invoiceWeek = snapToSunday(localToday()) || "";
  const invoiceCard = el("section", "card span-2");
  invoiceCard.append(el("h2", null, "Weekly invoices"));
  invoiceCard.append(
    el(
      "p",
      "hint",
      "Monday through Sunday, Central Time. This creates a draft for every company with hours that week. Drafts can be generated again. Ready and sent invoices stay as they are.",
    ),
  );
  const week = document.createElement("input");
  week.id = "invoice-week";
  week.type = "date";
  week.value = state.invoiceWeek;
  const generate = el("button", "primary-dark", "Generate draft invoices");
  generate.type = "button";
  generate.id = "generate-invoices";
  const weekPair = el("div", "dash-pair");
  weekPair.append(field("Week ending", week), generate);
  invoiceCard.append(weekPair);
  columns.append(invoiceCard);

  if (payload.companies.length === 0 && payload.unassigned.length === 0) {
    columns.append(el("p", "empty-copy", payload.scope === "mine" ? "No companies in Mine." : "No companies yet."));
  }
  for (const company of payload.companies) columns.append(renderCompanyCard(company, payload));

  if (payload.unassigned.length) {
    const loose = el("section", "card");
    loose.dataset.companyName = "Unassigned";
    loose.append(el("h2", null, "Unassigned"));
    loose.append(el("p", "hint", "Job sites with no company. Existing projects stay here until you assign them."));
    for (const site of payload.unassigned) loose.append(renderSite(site, "", payload));
    columns.append(loose);
  }
  panels.companies.append(intro, columns);
}

function renderActivity(payload, directory) {
  const names = nameIndex(directory);
  panels.activity.replaceChildren();
  const intro = el("p", "hint", "Newest first. This log is append-only.");
  const stack = el("div", "stack");
  if (!payload.entries.length) stack.append(el("p", "empty-copy", "No activity yet."));
  for (const entry of payload.entries) {
    const summary = activitySummary(entry, names);
    const card = el("article", "card");
    card.dataset.action = entry.action;
    const head = el("div", "audit-head");
    head.append(el("h2", "audit-action", summary.title));
    head.append(el("p", "audit-meta", summary.meta));
    card.append(head);
    if (summary.lines.length === 0) {
      card.append(el("p", "audit-change", "No field changes."));
    } else {
      const list = el("ul", "audit-changes");
      for (const line of summary.lines) list.append(el("li", "audit-change", line));
      card.append(list);
    }
    const details = el("div", "audit-details");
    const toggle = el("button", "audit-toggle", "Show details");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    const raw = el("div", "audit-json audit-raw");
    raw.hidden = true;
    raw.append(jsonBlock("Before", redactRecord(entry.before)), jsonBlock("After", redactRecord(entry.after)));
    details.append(toggle, raw);
    card.append(details);
    stack.append(card);
  }
  panels.activity.append(intro, stack);
}

function jsonBlock(label, value) {
  const wrap = el("div");
  wrap.append(el("p", "hint", label));
  const pre = el("pre", "dash-json", value == null ? "—" : JSON.stringify(value, null, 2));
  wrap.append(pre);
  return wrap;
}

async function loadOut() {
  const payload = await api(`/api/admin/out?scope=${state.scope}`);
  renderOut(payload);
}

async function loadCompanies() {
  const payload = await api(`/api/admin/companies?scope=${state.scope}`);
  renderCompanies(payload);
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

async function showTab(tab) {
  state.tab = tab;
  for (const name of TABS) {
    const on = name === tab;
    document.querySelector(`#tab-${name}`).setAttribute("aria-selected", on ? "true" : "false");
    panels[name].hidden = !on;
  }
  scopeSwitch.hidden = tab === "activity" || tab === "password";
  armTimer();
  if (tab === "out") await loadOut();
  else if (tab === "companies") await loadCompanies();
  else if (tab === "activity") await loadActivity();
}

function setScope(scope) {
  state.scope = scope;
  document.querySelector("#scope-mine").setAttribute("aria-pressed", scope === "mine" ? "true" : "false");
  document.querySelector("#scope-all").setAttribute("aria-pressed", scope === "all" ? "true" : "false");
}

function formData(form) {
  return Object.fromEntries(new FormData(form));
}

function bind() {
  document.querySelector("#logout").addEventListener("click", () => {
    const token = state.token;
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    state.token = "";
    leave();
    if (!token) return;
    fetch("/api/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  });

  for (const name of TABS) {
    document.querySelector(`#tab-${name}`).addEventListener("click", () => {
      guard(async () => {
        setStatus("");
        await showTab(name);
      });
    });
  }

  document.querySelector("#password-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector("#password-submit");
    guard(async () => {
      setPasswordFeedback("", "");
      submit.disabled = true;
      const label = submit.textContent;
      submit.textContent = "Changing…";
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
          result.message || "Password changed. This browser stays signed in. Other sessions were signed out.",
        );
      } catch (error) {
        if (error?.redirect) throw error;
        setPasswordFeedback(error.message || "Could not change the password.", "");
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

  panels.companies.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target;
    guard(async () => {
      if (form.id === "create-company") {
        const data = formData(form);
        const created = await api("/api/admin/companies", {
          method: "POST",
          body: {
            name: data.name,
            contactName: data.contactName,
            phone: data.phone,
            city: data.city,
            address: data.address,
            ownerId: data.ownerId,
            active: data.active === "yes",
          },
        });
        await loadCompanies();
        setStatus(`Created ${created.name}.`);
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
            city: data.city,
            address: data.address,
            active: data.active === "yes",
          },
        });
        await loadCompanies();
        setStatus(`Saved ${saved.name}.`);
      }
    });
  });

  panels.activity.addEventListener("click", (event) => {
    const button = event.target.closest(".audit-toggle");
    if (!button) return;
    const raw = button.parentElement.querySelector(".audit-raw");
    const open = raw.hidden;
    raw.hidden = !open;
    button.textContent = open ? "Hide details" : "Show details";
    button.setAttribute("aria-expanded", open ? "true" : "false");
  });

  panels.companies.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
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
        setStatus("Moved the job site.");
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
        setStatus("Updated the company owner.");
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
        setStatus("Updated the job site owner.");
      });
      return;
    }
    if (button.dataset.saveCompanyRate && card) {
      const billRate = card.querySelector(".company-bill-rate").value;
      guard(async () => {
        await api(`/api/admin/companies/${button.dataset.saveCompanyRate}`, {
          method: "POST",
          body: { billRate },
        });
        await loadCompanies();
        setStatus(billRate.trim() ? "Saved the bill rate." : "Cleared the bill rate.");
      });
      return;
    }
    if (button.dataset.saveProjectRate) {
      const site = button.closest("[data-site-id]");
      const billRate = site.querySelector(".site-bill-rate").value;
      guard(async () => {
        await api(`/api/admin/projects/${button.dataset.saveProjectRate}/bill-rate`, {
          method: "POST",
          body: { billRate },
        });
        await loadCompanies();
        setStatus(billRate.trim() ? "Saved the job site bill rate." : "Cleared the job site bill rate.");
      });
      return;
    }
    if (button.id === "generate-invoices") {
      const input = document.querySelector("#invoice-week");
      const snapped = input.value && isValidISODate(input.value) ? snapToSunday(input.value) : "";
      if (!snapped) {
        setError("Choose the Sunday that ends the week.");
        return;
      }
      input.value = snapped;
      state.invoiceWeek = snapped;
      guard(async () => {
        const result = await api("/api/admin/invoices/generate", {
          method: "POST",
          body: { weekEnding: snapped },
        });
        await loadCompanies();
        setStatus(
          `Week ending ${result.weekEnding}: ${result.created.length} created, ${result.updated.length} updated, ${result.skipped.length} already issued.`,
        );
      });
      return;
    }
    if (button.dataset.readyInvoice) {
      guard(async () => {
        const saved = await api(`/api/admin/invoices/${button.dataset.readyInvoice}/ready`, { method: "POST", body: {} });
        await loadCompanies();
        setStatus(`${saved.number} is Ready.`);
      });
      return;
    }
    if (button.dataset.sendInvoice) {
      guard(async () => {
        const saved = await api(`/api/admin/invoices/${button.dataset.sendInvoice}/send`, { method: "POST", body: {} });
        await loadCompanies();
        setStatus(`Sent ${saved.number} to the client portal.`);
      });
      return;
    }
    if (button.dataset.confirmInvoice) {
      guard(async () => {
        const saved = await api(`/api/admin/invoices/${button.dataset.confirmInvoice}/confirm`, { method: "POST", body: {} });
        await loadCompanies();
        setStatus(`${saved.number} is Paid.`);
      });
    }
  });

  panels.companies.addEventListener("change", (event) => {
    if (event.target.id !== "invoice-week") return;
    const snapped = snapToSunday(event.target.value);
    if (!snapped) return;
    event.target.value = snapped;
    state.invoiceWeek = snapped;
  });
}

async function boot() {
  if (!state.token) {
    leave();
    return;
  }
  let me;
  try {
    me = await api("/api/me");
  } catch (error) {
    if (!error?.redirect) leave();
    return;
  }
  if (!me || me.role !== "admin") {
    leave();
    return;
  }
  state.me = me;
  who.textContent = `Signed in as ${me.name}`;
  gate.hidden = true;
  dash.hidden = false;
  bind();
  try {
    await showTab("out");
  } catch (error) {
    if (!error?.redirect) setError(error.message || "Could not load the dashboard.");
  }
}

boot();
