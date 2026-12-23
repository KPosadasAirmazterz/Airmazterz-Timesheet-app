import { applyStatic, onLanguageChange, t, translateError } from "./i18n.js";

const token = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
const statusEl = document.querySelector("#setup-status");
const whoEl = document.querySelector("#setup-who");
const expiresEl = document.querySelector("#setup-expires");
const errorEl = document.querySelector("#setup-error");
const form = document.querySelector("#setup-form");
const successEl = document.querySelector("#setup-success");
const signIn = document.querySelector("#go-admin-signin");
const submit = document.querySelector("#setup-submit");

let invite = null;
let done = false;
let errorMessage = "";

function showError(message) {
  errorMessage = message || "";
  errorEl.hidden = !errorMessage;
  errorEl.textContent = errorMessage ? translateError(errorMessage) : "";
}

function paintInvite() {
  if (!invite || done) return;
  statusEl.hidden = true;
  whoEl.hidden = false;
  whoEl.textContent = t("{name} · {username}", { name: invite.name, username: invite.username });
  expiresEl.hidden = false;
  expiresEl.textContent = t("This link expires {when}. It works once.", { when: invite.expiresCentral });
  form.hidden = false;
}

async function loadInvite() {
  showError("");
  try {
    const response = await fetch(`/api/admin-setup/${encodeURIComponent(token)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      statusEl.hidden = true;
      form.hidden = true;
      showError(data.error || "This link is not valid.");
      signIn.hidden = false;
      return;
    }
    invite = data;
    paintInvite();
  } catch {
    statusEl.hidden = true;
    showError("Could not check this link.");
    signIn.hidden = false;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  showError("");
  submit.disabled = true;
  const label = submit.textContent;
  submit.textContent = t("Saving…");
  try {
    const response = await fetch(`/api/admin-setup/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        password: form.password.value,
        confirmPassword: form.confirmPassword.value,
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      showError(data.error || "Could not save the password.");
      if (response.status === 404 || response.status === 410) {
        form.hidden = true;
        signIn.hidden = false;
      }
      return;
    }
    done = true;
    form.hidden = true;
    whoEl.hidden = true;
    expiresEl.hidden = true;
    statusEl.hidden = true;
    successEl.hidden = false;
    signIn.hidden = false;
    form.reset();
  } catch {
    showError("Could not save the password.");
  } finally {
    submit.disabled = false;
    submit.textContent = label;
  }
});

onLanguageChange(() => {
  applyStatic();
  if (invite && !done) paintInvite();
  if (errorMessage) showError(errorMessage);
});

loadInvite();
