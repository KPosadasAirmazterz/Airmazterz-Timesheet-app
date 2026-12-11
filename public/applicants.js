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
  errorEl.textContent = message || "";
}

async function api(path) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${state.token}` } });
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
  return n === 1 ? "1 year" : `${n} years`;
}

function term(label, value) {
  const wrap = el("div");
  wrap.append(el("dt", null, label), el("dd", null, value || "—"));
  return wrap;
}

function renderList(applicants) {
  listEl.replaceChildren();
  detailEl.hidden = true;
  detailEl.replaceChildren();
  listEl.hidden = false;
  listNote.hidden = false;
  if (!applicants.length) {
    listEl.append(el("p", "hint", "No applications yet."));
    return;
  }
  for (const person of applicants) {
    const button = el("button", "applicant-row");
    button.type = "button";
    button.append(
      el("strong", null, person.fullName),
      el("span", null, `${person.position} · ${yearsText(person.yearsExperience)}`),
    );
    const meta = el("p", "hint", `${person.phone} · ${person.submittedCentral}`);
    button.append(meta);
    button.addEventListener("click", () => {
      showDetail(person.id).catch((error) => {
        if (!error?.redirect) setError(error.message || "Could not open that application.");
      });
    });
    listEl.append(button);
  }
}

function renderDetail(person) {
  listEl.hidden = true;
  listNote.hidden = true;
  detailEl.hidden = false;
  detailEl.replaceChildren();

  const back = el("button", "ghost", "Back to list");
  back.type = "button";
  back.addEventListener("click", () => {
    setError("");
    listEl.hidden = false;
    listNote.hidden = false;
    detailEl.hidden = true;
  });

  const card = el("article", "card");
  card.append(el("h2", null, person.fullName));
  const facts = el("dl", "detail-list");
  facts.append(
    term("Position", person.positionLabel),
    term("Years of experience", yearsText(person.yearsExperience)),
    term("Own tools", person.ownToolsLabel),
    term("Driver's license and transportation", person.driversLicenseLabel),
    term("Licenses or certifications", person.certifications || "None listed"),
    term("Willing to travel", person.willingToTravelLabel),
    term("Preferred language", person.preferredLanguageLabel),
    term("Phone", person.phone),
    term("Email", person.email),
    term("City and state", person.cityState),
    term("Can start", formatDate(person.availabilityStart)),
    term("Submitted", person.submittedCentral),
    term("Accurate information", person.consent ? "Yes" : "No"),
  );
  card.append(facts);

  card.append(el("h3", null, "Recent work"));
  if (!person.workHistory.length) {
    card.append(el("p", "hint", "No recent employers listed."));
  }
  for (const job of person.workHistory) {
    const block = el("div", "repeat-card");
    block.append(el("h3", null, job.company));
    block.append(el("p", null, `${job.role} · ${job.dates}`));
    block.append(el("p", "hint", job.duties));
    card.append(block);
  }

  card.append(el("h3", null, "References"));
  for (const personRef of person.references) {
    const block = el("div", "repeat-card");
    block.append(el("h3", null, personRef.name));
    block.append(el("p", null, `${personRef.relationship} · ${personRef.company}`));
    block.append(el("p", "hint", personRef.phone));
    card.append(block);
  }

  detailEl.append(back, card);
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
  if (!me || me.role !== "admin") {
    leave();
    return;
  }
  who.textContent = `Signed in as ${me.name}`;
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
    const data = await api("/api/admin/applicants");
    renderList(data.applicants);
  } catch (error) {
    if (!error?.redirect) setError(error.message || "Could not load applicants.");
  }
}

boot();
