import { onLanguageChange, t, translateError } from "./packet-i18n.js";
import { renderPacket } from "./packet-view.js";
import { isOfficeAdmin } from "./shared/roles.js";

const TOKEN_KEY = "airmazterz.session";
const gate = document.querySelector("#gate");
const screen = document.querySelector("#screen");
const who = document.querySelector("#who");
const errorEl = document.querySelector("#error");
const workerEl = document.querySelector("#worker");
const workerId = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");

const state = { token: sessionStorage.getItem(TOKEN_KEY) || "" };
let packet = null;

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

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function paint() {
  workerEl.replaceChildren();
  if (!packet) return;
  workerEl.append(el("h2", null, packet.worker.name));
  if (!packet.packet) {
    workerEl.append(el("p", "hint", t("No new-hire packet is attached to this worker.")));
    return;
  }
  const link = el("a", "ghost packet-link", t("Open applicant record"));
  link.href = `/admin/applicants?id=${encodeURIComponent(packet.packet.applicationId)}`;
  workerEl.append(link);
  const host = el("div");
  workerEl.append(host);
  if (packet.worker.trade) workerEl.append(el("p", "detail", `${t("Trade / profession")}: ${packet.worker.trade}`));
  renderPacket(host, packet.packet, {
    onReveal: async (field) => {
      const data = await api(`/api/admin/workers/${encodeURIComponent(workerId)}/packet/reveal`, {
        method: "POST",
        body: { field },
      });
      return data.value;
    },
    onSave: async (body) => {
      const saved = await api(`/api/admin/workers/${encodeURIComponent(workerId)}/packet`, {
        method: "POST",
        body,
      });
      packet.packet = saved;
      return saved;
    },
  });
}

async function boot() {
  if (!state.token || !/^[0-9a-f-]{36}$/i.test(workerId)) {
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
    packet = await api(`/api/admin/workers/${encodeURIComponent(workerId)}/packet`);
    paint();
  } catch (error) {
    if (!error?.redirect) setError(error.message || "Could not open that worker.");
  }
}

onLanguageChange(() => {
  if (packet && screen.hidden === false) paint();
});

boot();
