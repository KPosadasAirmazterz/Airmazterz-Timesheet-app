import { onLanguageChange, t, translateError } from "./packet-i18n.js";
import { renderPacket } from "./packet-view.js";
import { isOfficeAdmin } from "./shared/roles.js";

const TOKEN_KEY = "airmazterz.session";

const gate = document.querySelector("#gate");
const screen = document.querySelector("#screen");
const who = document.querySelector("#who");
const errorEl = document.querySelector("#error");
const listNote = document.querySelector("#list-note");
const listEl = document.querySelector("#list");
const detailEl = document.querySelector("#detail");

const state = {
  token: sessionStorage.getItem(TOKEN_KEY) || "",
  person: null,
  workers: [],
  applicants: [],
  placements: [],
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function leave() {
  location.replace("/");
}

function setError(message) {
  errorEl.hidden = !message;
  errorEl.textContent = message ? translateError(message) : "";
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

function formatDate(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return iso || "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function yearsText(value) {
  const n = Number(value);
  return n === 1 ? t("1 year") : t("{n} years", { n });
}

function term(label, value) {
  const wrap = el("div");
  wrap.append(el("dt", null, t(label)), el("dd", null, value || "—"));
  return wrap;
}

function renderList(applicants) {
  listEl.replaceChildren();
  detailEl.hidden = true;
  detailEl.replaceChildren();
  listEl.hidden = false;
  listNote.hidden = false;
  if (!applicants.length) {
    listEl.append(el("p", "hint", t("No applications yet.")));
    return;
  }
  for (const person of applicants) {
    const button = el("button", "applicant-row");
    button.type = "button";
    button.append(el("strong", null, person.fullName));
    if (person.source === "existing") button.append(el("span", null, t("Existing employee")));
    else button.append(el("span", null, `${person.position} · ${yearsText(person.yearsExperience)}`));
    const meta = el("p", "hint", `${person.phone} · ${person.submittedCentral}`);
    button.append(meta);
    if (person.hired) button.append(el("p", "hint", t("Hired")));
    else if (person.hasPacket && person.packetReviewed) button.append(el("p", "hint", t("Packet done")));
    else if (person.hasPacket) button.append(el("p", "hint", t("Waiting for office review")));
    button.addEventListener("click", () => {
      showDetail(person.id).catch((error) => {
        if (!error?.redirect) setError(error.message || "Could not open that application.");
      });
    });
    listEl.append(button);
  }
}

function renderDetail(person) {
  state.person = person;
  listEl.hidden = true;
  listNote.hidden = true;
  detailEl.hidden = false;
  detailEl.replaceChildren();

  const back = el("button", "ghost", t("Back to list"));
  back.type = "button";
  back.addEventListener("click", () => {
    setError("");
    state.person = null;
    renderList(state.applicants);
  });

  const card = el("article", "card");
  card.append(el("h2", null, person.fullName));
  if (person.source === "existing") card.append(el("p", "badge", t("Existing employee")));
  if (person.hired) {
    card.append(
      el(
        "p",
        "hired-banner",
        person.workerName ? t("On the roster as {name}", { name: person.workerName }) : t("Hired"),
      ),
    );
  }
  if (person.source === "existing") {
    card.append(el("p", "detail", `${t("Username")}: ${person.username || "—"}`));
  }
  if (person.source === "existing" && person.hasLast4 && person.employeeId) {
    const show = el("button", "ghost", t("Show last 4"));
    show.type = "button";
    show.id = "show-last4";
    show.addEventListener("click", async () => {
      try {
        const result = await api(`/api/admin/employees/${encodeURIComponent(person.employeeId)}/ssn-last4/reveal`, {
          method: "POST",
          body: {},
        });
        show.replaceWith(el("p", "detail", `${t("Last 4 of SSN")}: ${result.viewable ? result.last4 : t(result.message || "No last 4 is on file.")}`));
      } catch (error) {
        if (!error?.redirect) setError(error.message || "Could not show that number.");
      }
    });
    card.append(show);
  }
  if (person.source === "existing") {
    if (!person.w9) {
      card.append(el("p", "detail", t("1099 / W-9 not finished")));
    } else {
      card.append(el("h3", null, t("1099 / W-9")));
      card.append(el("p", "detail", `${t("Legal name")}: ${person.w9.legalName}`));
      if (person.w9.businessName) card.append(el("p", "detail", `${t("Business name")}: ${person.w9.businessName}`));
      card.append(el("p", "detail", `${t("Tax classification")}: ${t(person.w9.taxClassLabel)}`));
      card.append(el("p", "detail", `${t("Mailing address")}: ${person.w9.address1}, ${person.w9.city}, ${person.w9.state} ${person.w9.zip}`));
      card.append(el("p", "detail", `${t("Date")}: ${person.w9.signedDate}`));
      if (person.w9.tinOnFile === false) {
        card.append(el("p", "detail", t("Social Security number, ITIN, or EIN: not entered")));
      } else {
        const showTin = el("button", "ghost", t("Show TIN"));
        showTin.type = "button";
        showTin.id = "show-w9-tin";
        showTin.addEventListener("click", async () => {
          try {
            const result = await api(`/api/admin/employees/${encodeURIComponent(person.employeeId)}/w9-tin/reveal`, {
              method: "POST",
              body: {},
            });
            showTin.replaceWith(el("p", "detail", `${t("TIN")}: ${result.viewable ? result.tin : t(result.message || "This TIN could not be opened.")}`));
          } catch (error) {
            if (!error?.redirect) setError(error.message || "Could not show that number.");
          }
        });
        card.append(showTin);
      }
    }
  }
  const facts = el("dl", "detail-list");
  if (person.source !== "existing") facts.append(
    term("Position", person.positionLabel),
    term("Years of experience", yearsText(person.yearsExperience)),
    term("Own tools", person.ownToolsLabel),
    term("Driver's license and transportation", person.driversLicenseLabel),
    term("Licenses or certifications", person.certifications || t("None listed")),
    term("Willing to travel", person.willingToTravelLabel),
    term("Preferred language", person.preferredLanguageLabel),
    term("Phone", person.phone),
    term("Email", person.email),
    term("City and state", person.cityState),
    term("Street address", [person.address1, person.address2].filter(Boolean).join(", ")),
    term("ZIP code", person.zip),
    term("Emergency contact", person.emergency ? `${person.emergency.name} · ${person.emergency.relationship} · ${person.emergency.phone}` : ""),
    term("Can start", formatDate(person.availabilityStart)),
    term("Submitted", person.submittedCentral),
    term("Accurate information", person.consent ? t("Yes") : t("No")),
  );
  if (person.source !== "existing") card.append(facts);

  if (person.source !== "existing") card.append(el("h3", null, t("Recent work")));
  if (person.source !== "existing" && !person.workHistory.length) {
    card.append(el("p", "hint", t("No recent employers listed.")));
  }
  for (const job of person.workHistory) {
    const block = el("div", "repeat-card");
    block.append(el("h3", null, job.company));
    block.append(el("p", null, `${job.role} · ${job.dates}`));
    block.append(el("p", "hint", job.duties));
    card.append(block);
  }

  if (person.source !== "existing") card.append(el("h3", null, t("References")));
  if (person.source !== "existing" && !person.references.length) {
    card.append(el("p", "hint", t("No references listed.")));
  }
  for (const personRef of person.references) {
    const block = el("div", "repeat-card");
    block.append(el("h3", null, personRef.name));
    block.append(el("p", null, `${personRef.relationship} · ${personRef.company}`));
    block.append(el("p", "hint", personRef.phone));
    card.append(block);
  }

  const packetCard = el("article", "card");
  packetCard.append(el("h2", null, t("New-hire packet")));
  if (!person.hasPacket) {
    packetCard.append(el("p", "hint", t("Send this after you offer the job. The link expires in 7 days, works once, and does not need an account.")));
    const send = el("button", "primary-dark", t("Send new-hire packet"));
    send.type = "button";
    send.addEventListener("click", () => {
      sendLink(person.id, packetCard).catch((error) => {
        if (!error?.redirect) setError(error.message || "Could not send that link.");
      });
    });
    packetCard.append(send);
  } else {
    const open = el("button", "primary-dark", t("Open new-hire packet"));
    open.type = "button";
    open.addEventListener("click", () => {
      openPacket(person.id, packetCard).catch((error) => {
        if (!error?.redirect) setError(error.message || "Could not open that packet.");
      });
    });
    packetCard.append(open);
  }
  detailEl.append(back, card, packetCard);
}

async function sendLink(id, packetCard) {
  setError("");
  const data = await api(`/api/admin/applicants/${encodeURIComponent(id)}/hire-link`, { method: "POST", body: {} });
  const box = el("div", "attach-row");
  const label = el("label", null, t("Link to text"));
  label.htmlFor = "hire-link";
  const input = el("input");
  input.id = "hire-link";
  input.readOnly = true;
  input.value = data.url;
  const copy = el("button", "ghost", t("Copy link"));
  copy.type = "button";
  copy.addEventListener("click", async () => {
    input.focus();
    input.select();
    try {
      await navigator.clipboard.writeText(data.url);
      copy.textContent = t("Link copied.");
    } catch {
      copy.textContent = t("Select the link and copy it.");
    }
  });
  box.append(
    label,
    input,
    copy,
    el("p", "hint", t("This link works once and expires {when}. Text it to the person after you offer the job.", { when: data.expiresCentral })),
  );
  const again = el("button", "ghost", t("Send a new link"));
  again.type = "button";
  again.addEventListener("click", () => {
    sendLink(id, packetCard).catch((error) => {
      if (!error?.redirect) setError(error.message || "Could not send that link.");
    });
  });
  packetCard.replaceChildren(box, again);
}

function payMethodText(method) {
  if (method === "check_mail") return t("Paper check by mail");
  if (method === "check_pickup") return t("Paper check picked up at the office");
  return t("Direct deposit");
}

function rosterLink(workerId) {
  const link = el("a", "ghost packet-link", t("Open this worker on the roster"));
  link.href = `/admin#worker=${encodeURIComponent(workerId)}`;
  return link;
}

function hiredSummary(packet) {
  const box = el("div", "hired-banner");
  const name = packet.employeeName || state.person?.workerName || "";
  box.append(el("p", null, name ? t("On the roster as {name}", { name }) : t("Hired")));
  if (packet.employeeId) box.append(rosterLink(packet.employeeId));
  return box;
}

function hireConfirmation(worker) {
  const box = el("div", "hired-banner");
  box.id = "hire-confirmation";
  box.append(el("h3", null, t("Added to the roster")));
  box.append(el("p", null, t("{name} is an active worker.", { name: worker.name })));
  const facts = el("dl", "detail-list");
  facts.append(
    term("Username", worker.username),
    ...(worker.keptLogin ? [] : [term("PIN", worker.pin)]),
    term("Company", worker.companyName || t("No company")),
    term("Job site", worker.siteLabel || t("No job site")),
    term("Trade", worker.trade),
    term("Phone", worker.phone),
    term("Email", worker.email),
    term("Pay method", payMethodText(worker.payMethod)),
  );
  box.append(facts);
  box.append(
    el(
      "p",
      null,
      worker.keptLogin
        ? t("They keep the username and PIN they chose. Open the roster and use Show PIN to see it.")
        : t("The PIN is {pin}. It is saved on this worker. Open the roster and use Show PIN if you need it again.", {
            pin: worker.pin,
          }),
    ),
  );
  box.append(rosterLink(worker.id));
  return box;
}

function fillJobSites(companySelect, siteSelect) {
  const chosen = state.placements.find((item) => item.id === companySelect.value);
  siteSelect.replaceChildren();
  const none = el("option", null, t("No job site"));
  none.value = "";
  siteSelect.append(none);
  siteSelect.disabled = !chosen;
  if (!chosen) return;
  for (const job of chosen.sites || []) {
    const option = el("option", null, job.label);
    option.value = job.id;
    siteSelect.append(option);
  }
}

function approveStep(id, packetCard) {
  const step = el("div", "attach-row approve-step");
  step.append(el("h3", null, t("Approve and add to roster")));
  step.append(
    el(
      "p",
      "hint",
      t("This adds an active worker from this packet. The Social Security number stays on the packet. You can assign a company and a job site."),
    ),
  );
  const companyLabel = el("label", null, t("Company"));
  companyLabel.htmlFor = "approve-company";
  const company = el("select");
  company.id = "approve-company";
  const noneCompany = el("option", null, t("No company"));
  noneCompany.value = "";
  company.append(noneCompany);
  for (const item of state.placements) {
    const option = el("option", null, item.name);
    option.value = item.id;
    company.append(option);
  }
  const siteLabel = el("label", null, t("Job site"));
  siteLabel.htmlFor = "approve-site";
  const site = el("select");
  site.id = "approve-site";
  company.addEventListener("change", () => fillJobSites(company, site));
  fillJobSites(company, site);
  const button = el("button", "primary-dark", t("Approve and add to roster"));
  button.type = "button";
  button.id = "approve-roster";
  button.addEventListener("click", () => {
    approveHire(id, packetCard, button, company.value, site.value).catch((error) => {
      if (!error?.redirect) setError(error.message || "Could not add this worker.");
    });
  });
  step.append(companyLabel, company, siteLabel, site, button);
  return step;
}

function attachControls(id, packet, packetCard) {
  const attach = el("div", "attach-row");
  const select = el("select");
  select.id = "worker-select";
  const placeholder = el("option", null, t("Choose a worker"));
  placeholder.value = "";
  select.append(placeholder);
  if (!state.workers.length) {
    const none = el("option", null, t("No workers are on the list yet."));
    none.value = "";
    none.disabled = true;
    select.append(none);
  }
  for (const worker of state.workers) {
    const option = el("option", null, worker.hasPacket ? t("{name} (packet already attached)", { name: worker.name }) : worker.name);
    option.value = worker.id;
    select.append(option);
  }
  if (packet.employeeId) select.value = packet.employeeId;
  const button = el("button", "primary-dark", packet.employeeId ? t("Move to the selected worker") : t("Attach to this worker"));
  button.type = "button";
  button.addEventListener("click", () => {
    attachWorker(id, select.value, packetCard).catch((error) => {
      if (!error?.redirect) setError(error.message || "Could not attach that packet.");
    });
  });
  const label = el("label");
  label.htmlFor = "worker-select";
  label.textContent = t("Attach to a worker");
  attach.append(label, select, button);
  if (packet.employeeId) {
    const link = el("a", "ghost packet-link", t("Open worker record"));
    link.href = `/admin/workers/${encodeURIComponent(packet.employeeId)}`;
    attach.append(el("p", null, t("Attached to {name}", { name: packet.employeeName })), link);
  }
  return attach;
}

async function openPacket(id, packetCard) {
  setError("");
  const [packet, placements] = await Promise.all([
    api(`/api/admin/applicants/${encodeURIComponent(id)}/packet`),
    api("/api/admin/placements"),
  ]);
  state.placements = placements.companies || [];
  const host = el("div");
  const pieces = [];
  if (packet.hired) pieces.push(hiredSummary(packet));
  else if (!packet.employeeId || packet.pendingApproval) pieces.push(approveStep(id, packetCard));
  pieces.push(host);
  if (!packet.hired) pieces.push(attachControls(id, packet, packetCard));
  packetCard.replaceChildren(...pieces);
  renderPacket(host, packet, {
    onReveal: async (field) => {
      const data = await api(`/api/admin/applicants/${encodeURIComponent(id)}/packet/reveal`, {
        method: "POST",
        body: { field },
      });
      return data.value;
    },
    onSave: async (body) => {
      const saved = await api(`/api/admin/applicants/${encodeURIComponent(id)}/packet`, {
        method: "POST",
        body,
      });
      const listed = await api("/api/admin/applicants");
      state.applicants = listed.applicants || [];
      return saved;
    },
  });
}

async function approveHire(id, packetCard, button, companyId, projectId) {
  setError("");
  button.disabled = true;
  const previous = button.textContent;
  button.textContent = t("Adding…");
  try {
    const body = {};
    if (companyId) body.companyId = companyId;
    if (projectId) body.projectId = projectId;
    const result = await api(`/api/admin/applicants/${encodeURIComponent(id)}/approve`, {
      method: "POST",
      body,
    });
    const worker = result.worker;
    if (state.person && state.person.id === id) {
      state.person.hired = true;
      state.person.workerId = worker.id;
      state.person.workerName = worker.name;
    }
    const listed = state.applicants.find((person) => person.id === id);
    if (listed) listed.hired = true;
    state.workers = (await api("/api/admin/workers")).workers;
    await openPacket(id, packetCard);
    const existing = packetCard.querySelector(".hired-banner");
    if (existing) existing.replaceWith(hireConfirmation(worker));
    else packetCard.prepend(hireConfirmation(worker));
  } catch (error) {
    button.disabled = false;
    button.textContent = previous;
    if (!error?.redirect) setError(error.message || "Could not add this worker.");
  }
}

async function attachWorker(id, employeeId, packetCard) {
  if (!employeeId) {
    setError("Choose a worker.");
    return;
  }
  setError("");
  await api(`/api/admin/applicants/${encodeURIComponent(id)}/packet/worker`, {
    method: "POST",
    body: { employeeId },
  });
  state.workers = (await api("/api/admin/workers")).workers;
  await openPacket(id, packetCard);
}

async function showDetail(id) {
  setError("");
  const person = await api(`/api/admin/applicants/${encodeURIComponent(id)}`);
  renderDetail(person);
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
  if (!me || !isOfficeAdmin(me.role)) {
    leave();
    return;
  }
  who.textContent = t("Signed in as {name}", { name: me.name });
  gate.hidden = true;
  screen.hidden = false;

  document.querySelector("#logout").addEventListener("click", () => {
    const token = state.token;
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
    state.token = "";
    leave();
    if (!token) return;
    fetch("/api/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  });

  try {
    const [data, workers] = await Promise.all([api("/api/admin/applicants"), api("/api/admin/workers")]);
    state.workers = workers.workers;
    state.applicants = data.applicants;
    renderList(state.applicants);
    const requested = new URLSearchParams(location.search).get("id");
    if (requested) await showDetail(requested);
  } catch (error) {
    if (!error?.redirect) setError(error.message || "Could not load applicants.");
  }
}

onLanguageChange(() => {
  if (state.person) renderDetail(state.person);
});

boot();
