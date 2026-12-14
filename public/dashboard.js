import { overtimeBadgeLabel } from "./admin.js";
import { activitySummary, nameIndex, redactRecord } from "./activity-text.js";
import { locale, onLanguageChange, t, translateClockLabel, translateError } from "./i18n.js";
import { deletionBody } from "./retention-confirm.js";
import { renderInvoice } from "./invoice-view.js";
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
  keys: document.querySelector("#panel-keys"),
  records: document.querySelector("#panel-records"),
};

const TABS = ["out", "companies", "activity", "password", "keys", "records"];

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  me: null,
  tab: "out",
  scope: "mine",
  timer: null,
  busy: false,
  revealedKey: null,
  invoice: null,
  retention: null,
  pendingDelete: null,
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

function formatHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(rounded)) return "0";
  return rounded.toFixed(2).replace(/\.?0+$/, "");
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
        if (worker.longShift) person.dataset.longShift = "true";
        person.append(el("h3", null, worker.name));
        const badge = overtimeBadgeLabel(worker.weeklyOvertime);
        if (badge) {
          const flag = el("p", "ot-flag", badge);
          flag.dataset.overtime = String(worker.weeklyOvertime);
          person.append(flag);
        }
        person.append(el("p", null, t("In {time}", { time: translateClockLabel(worker.clockInCentral) })));
        person.append(el("p", "hours", t("{hours} hours so far", { hours: formatHours(worker.hoursSoFar) })));
        if (worker.longShift) person.append(el("p", "shift-flag", t("Open more than 12 hours")));
        if (worker.location?.mapUrl) {
          const link = el("a", "map-link", t("Map"));
          link.href = worker.location.mapUrl;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          person.append(link);
        } else {
          person.append(el("p", "no-location", t("no location")));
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

  const move = el("div", "dash-pair");
  const moveSelect = selectEl(
    [{ value: "", label: t("Unassigned") }, ...payload.allCompanies.map((company) => ({ value: company.id, label: company.name }))],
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
  view.append(detailLine(t("Contact"), company.contactName));
  view.append(detailLine(t("Phone"), company.phone));
  view.append(detailLine(t("City"), company.city));
  view.append(detailLine(t("Address"), company.address));
  view.append(detailLine(t("Owner"), ownerText(company.owner)));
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
  view.append(ownerPair, renderPortal(company));

  if (company.sites.length === 0) view.append(el("p", "hint", t("No job sites yet.")));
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
      { value: "yes", label: t("Active") },
      { value: "no", label: t("Inactive") },
    ],
    company.active ? "yes" : "no",
  );
  active.name = "active";
  form.append(
    field(t("Company name"), name, "span-2"),
    field(t("Contact name"), contact),
    field(t("Phone"), phone),
    field(t("City"), city),
    field(t("Address"), address),
    field(t("Active"), active),
  );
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

function renderPortal(company) {
  const block = el("div", "site");
  block.append(el("h3", null, t("Company login")));
  block.append(el("p", "hint", t("Foremen at this company share this login.")));
  const username = document.createElement("input");
  username.className = "portal-username";
  username.maxLength = 40;
  username.autocomplete = "off";
  username.value = company.portalUsername || "";
  const pin = document.createElement("input");
  pin.className = "portal-pin";
  pin.type = "password";
  pin.inputMode = "numeric";
  pin.maxLength = 8;
  pin.autocomplete = "new-password";
  if (company.portalUsername) pin.placeholder = t("New PIN");
  const active = selectEl(
    [
      { value: "yes", label: t("On") },
      { value: "no", label: t("Off") },
    ],
    company.portalActive ? "yes" : "no",
  );
  active.className = "portal-active";
  const button = el("button", "primary-dark", t("Save login"));
  button.type = "button";
  button.dataset.savePortal = company.id;
  const pair = el("div", "dash-pair");
  pair.append(field(t("Username"), username), field(t("PIN"), pin), field(t("Login"), active), button);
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
    const choices = assignments.projects.map((project) => ({ value: project.id, label: project.name }));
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
    const ratePair = el("div", "dash-pair");
    ratePair.append(field(t("Hourly rate"), rate), rateStatus);
    rate.addEventListener("input", () => scheduleRateSave(block));
    rate.addEventListener("blur", () => {
      clearTimeout(rateTimers.get(block.dataset.workerId));
      saveRate(block, rateEpoch.get(block.dataset.workerId));
    });
    block.append(pair, ratePair);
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

function renderCompanies(payload, assignments) {
  panels.companies.replaceChildren();
  const intro = el(
    "p",
    "hint",
    payload.scope === "mine" ? t("Mine · companies and job sites you own.") : t("All · every company and job site."),
  );
  const columns = el("div", "dash-columns");
  const createCard = el("section", "card span-2");
  createCard.append(el("h2", null, t("New company")));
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
      { value: "yes", label: t("Active") },
      { value: "no", label: t("Inactive") },
    ],
    "yes",
  );
  active.name = "active";
  const submit = el("button", "primary-dark span-2", t("Create company"));
  submit.type = "submit";
  form.append(
    field(t("Company name"), name, "span-2"),
    field(t("Contact name"), contact),
    field(t("Phone"), phone),
    field(t("City"), city),
    field(t("Address"), address),
    field(t("Owner"), owner),
    field(t("Active"), active),
    submit,
  );
  createCard.append(form);
  columns.append(renderAssignments(assignments), createCard);

  if (payload.companies.length === 0 && payload.unassigned.length === 0) {
    columns.append(el("p", "empty-copy", payload.scope === "mine" ? t("No companies in Mine.") : t("No companies yet.")));
  }
  for (const company of payload.companies) columns.append(renderCompanyCard(company, payload));

  if (payload.unassigned.length) {
    const loose = el("section", "card");
    loose.dataset.companyName = "Unassigned";
    loose.append(el("h2", null, t("Unassigned")));
    loose.append(el("p", "hint", t("Job sites with no company. Existing projects stay here until you assign them.")));
    for (const site of payload.unassigned) loose.append(renderSite(site, "", payload));
    columns.append(loose);
  }
  panels.companies.append(intro, columns);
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
    head.append(el("h2", "audit-action", summary.title));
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

async function loadOut() {
  const payload = await api(`/api/admin/out?scope=${state.scope}`);
  renderOut(payload);
}

async function loadCompanies() {
  const [payload, assignments] = await Promise.all([
    api(`/api/admin/companies?scope=${state.scope}`),
    api("/api/admin/assignments"),
  ]);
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
      ? t("Removes the application and the new-hire packet: W-4, I-9, direct deposit, and signature.")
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
      t("Tax records such as Form W-4 and pay data are normally kept 4 years. This period is under 4 years. Hours and pay rates stay. A lawyer should confirm this period."),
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
  scopeSwitch.hidden = tab === "activity" || tab === "password" || tab === "keys" || tab === "records";
  armTimer();
  if (tab === "out") await loadOut();
  else if (tab === "companies") await loadCompanies();
  else if (tab === "activity") await loadActivity();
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
        setStatus(t("Created {name}.", { name: created.name }));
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

  panels.activity.addEventListener("click", (event) => {
    const button = event.target.closest(".audit-toggle");
    if (!button) return;
    const raw = button.parentElement.querySelector(".audit-raw");
    const open = raw.hidden;
    raw.hidden = !open;
    button.textContent = open ? t("Hide details") : t("Show details");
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
        setStatus(t("Moved the job site."));
      });
      return;
    }
    if (button.dataset.savePortal && card) {
      const username = card.querySelector(".portal-username").value;
      const pin = card.querySelector(".portal-pin").value;
      const active = card.querySelector(".portal-active").value === "yes";
      guard(async () => {
        await api(`/api/admin/companies/${button.dataset.savePortal}/portal`, {
          method: "POST",
          body: { username, pin, active },
        });
        await loadCompanies();
        setStatus(t("Saved the company login for {name}.", { name: card.dataset.companyName }));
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
  document.querySelector("#invoice-week-help").textContent = t("Monday {start} through Sunday {end}, Central Time.", {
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
    const snapped = snapToSunday(weekInput.value);
    if (snapped) weekInput.value = snapped;
  }
  const params = new URLSearchParams();
  if (weekInput.value) params.set("weekEnding", weekInput.value);
  const companyId = document.querySelector("#invoice-company").value;
  if (companyId) params.set("companyId", companyId);
  paintInvoice(await api(`/api/admin/invoice?${params}`));
}

async function downloadCsv() {
  const button = document.querySelector("#download-csv");
  const params = new URLSearchParams();
  if (button.dataset.weekEnding) params.set("weekEnding", button.dataset.weekEnding);
  if (button.dataset.companyId) params.set("companyId", button.dataset.companyId);
  const response = await fetch(`/api/admin/invoice.csv?${params}`, {
    headers: { Authorization: `Bearer ${state.token}` },
  });
  if (response.status === 401 || response.status === 403) {
    leave();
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
  who.textContent = t("Signed in as {name}", { name: me.name });
  gate.hidden = true;
  dash.hidden = false;
  bind();
  try {
    await showTab("out");
  } catch (error) {
    if (!error?.redirect) setError(error.message || "Could not load the dashboard.");
  }
  onLanguageChange(() => {
    if (!state.me) return;
    who.textContent = t("Signed in as {name}", { name: state.me.name });
    setStatus("");
    setError("");
    if (state.invoice) paintInvoice(state.invoice);
    guard(async () => {
      await showTab(state.tab);
    });
  });
}

boot();
