import { activitySummary, nameIndex, redactRecord } from "./activity-text.js";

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

function formatRate(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "No pay rate";
  return `$${amount.toFixed(2)}/hr`;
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
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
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
  for (const worker of site.workers || []) {
    const line = el("p", "hours", `${worker.name} · ${formatRate(worker.hourlyRate)}`);
    line.dataset.employeeName = worker.name;
    if (worker.hourlyRate != null) line.dataset.payRate = String(worker.hourlyRate);
    block.append(line);
  }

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
  view.append(detailLine("Employees", String(company.employeeCount ?? 0)));
  view.append(detailLine("Owner", ownerText(company.owner)));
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

  if (company.sites.length === 0) view.append(el("p", "hint", "No job sites yet."));
  for (const site of company.sites) view.append(renderSite(site, company.id, payload));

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

function jobSiteOptions(payload) {
  const options = [];
  for (const company of payload.companies || []) {
    for (const site of company.sites || []) {
      if (!site.active) continue;
      options.push({ value: site.id, label: `${site.name} · ${company.name}` });
    }
  }
  for (const site of payload.unassigned || []) {
    if (!site.active) continue;
    options.push({ value: site.id, label: `${site.name} · Unassigned` });
  }
  options.sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
  return options;
}

function renderEmployeeRoster(payload) {
  const card = el("section", "card span-2");
  card.id = "employees-card";
  const count = payload.employeeCount ?? (payload.employees || []).length;
  card.append(el("h2", null, "Employees"));
  card.append(
    el(
      "p",
      "hint",
      count === 1 ? "1 employee. Pay rate is visible only on this admin screen." : `${count} employees. Pay rate is visible only on this admin screen.`,
    ),
  );
  const people = payload.employees || [];
  if (people.length === 0) {
    card.append(el("p", "empty-copy", "No employees in this view yet."));
  }
  for (const worker of people) {
    const person = el("article", "worker");
    person.dataset.employeeName = worker.name;
    if (worker.hourlyRate != null) person.dataset.payRate = String(worker.hourlyRate);
    person.append(el("h3", null, worker.name));
    const place = worker.projectName
      ? `${worker.projectName} · ${worker.companyName || "Unassigned"}`
      : "No job site";
    person.append(el("p", null, place));
    person.append(el("p", "hours", formatRate(worker.hourlyRate)));
    card.append(person);
  }

  const sites = jobSiteOptions(payload);
  const form = el("form", "dash-form");
  form.id = "add-employee";
  form.append(el("h2", "span-2", "Add employee"));
  form.append(
    el(
      "p",
      "hint span-2",
      "Username and PIN are this worker's sign-in. The company comes from the job site. Pay rate stays on this screen.",
    ),
  );
  const name = document.createElement("input");
  name.name = "name";
  name.required = true;
  name.maxLength = 80;
  name.autocomplete = "off";
  const username = document.createElement("input");
  username.name = "username";
  username.required = true;
  username.maxLength = 40;
  username.autocomplete = "off";
  username.autocapitalize = "none";
  username.spellcheck = false;
  const pin = document.createElement("input");
  pin.name = "pin";
  pin.type = "password";
  pin.required = true;
  pin.minLength = 6;
  pin.maxLength = 8;
  pin.inputMode = "numeric";
  pin.autocomplete = "new-password";
  const project = selectEl(
    [{ value: "", label: sites.length ? "Choose a job site" : "No active job site" }, ...sites],
    "",
  );
  project.name = "projectId";
  project.required = true;
  const rate = document.createElement("input");
  rate.name = "hourlyRate";
  rate.type = "number";
  rate.required = true;
  rate.min = "0.01";
  rate.max = "500";
  rate.step = "0.01";
  rate.inputMode = "decimal";
  rate.autocomplete = "off";
  const submit = el("button", "primary-dark span-2", "Add employee");
  submit.type = "submit";
  form.append(
    field("Name", name, "span-2"),
    field("Username", username),
    field("PIN", pin),
    field("Job site / company", project, "span-2"),
    field("Pay rate ($/hr)", rate),
    submit,
  );
  card.append(form);
  return card;
}

function renderCompanies(payload) {
  panels.companies.replaceChildren();
  const intro = el(
    "p",
    "hint",
    payload.scope === "mine" ? "Mine · companies and job sites you own." : "All · every company and job site.",
  );
  const columns = el("div", "dash-columns");
  columns.append(renderEmployeeRoster(payload));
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
      if (form.id === "add-employee") {
        const data = formData(form);
        const hourlyRate = Number(data.hourlyRate);
        const created = await api("/api/admin/employees", {
          method: "POST",
          body: {
            name: data.name,
            username: data.username,
            pin: data.pin,
            projectId: data.projectId,
            hourlyRate,
          },
        });
        await loadCompanies();
        const place = created.projectName
          ? `${created.projectName}${created.companyName ? ` · ${created.companyName}` : ""}`
          : "the job site";
        setStatus(`Added ${created.name} at ${place}, ${formatRate(created.hourlyRate)}.`);
        return;
      }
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
    }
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
