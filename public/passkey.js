import { startAuthentication, startRegistration, browserSupportsWebAuthn } from "/vendor/simplewebauthn-browser/index.js";
import { t } from "./i18n.js";

const DEVICE_KEY = "airmazterz.passkeyDevice";
const FAIL = "Fingerprint or face login failed. Use your name and PIN or password.";
const ALREADY =
  "This phone already has fingerprint or face login saved. If it does not sign you in, ask the office to revoke it, then delete the saved Airmazterz login in the phone's settings and try again.";

export function passkeySupported() {
  return browserSupportsWebAuthn();
}

export function savedPasskeyId() {
  try {
    return localStorage.getItem(DEVICE_KEY) || "";
  } catch {
    return "";
  }
}

export function rememberPasskeyId(id) {
  try {
    if (id) localStorage.setItem(DEVICE_KEY, id);
    else localStorage.removeItem(DEVICE_KEY);
  } catch {
    // Private mode can refuse storage. The button can be used again.
  }
}

export function paintPasskeyCard(card, { ready, busy = false } = {}) {
  if (!card) return;
  const status = card.querySelector(".passkey-status");
  const button = card.querySelector(".passkey-enroll");
  if (!passkeySupported()) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  const audience = card.dataset.passkeyAudience === "password" ? "password" : "pin";
  if (ready) {
    button.hidden = true;
    status.textContent = t("This phone is ready for fingerprint or face login.");
    return;
  }
  button.hidden = false;
  button.disabled = busy;
  button.textContent = busy ? t("Turning on…") : t("Turn on fingerprint or face login for this phone");
  status.textContent = t(
    audience === "password"
      ? "Use the fingerprint or face on this phone next time, instead of your password."
      : "Use the fingerprint or face on this phone next time, instead of your PIN.",
  );
}

export function showPasskeyLogin(button) {
  if (!button || !passkeySupported()) return;
  button.hidden = false;
  const orLine = button.previousElementSibling;
  if (orLine?.classList.contains("login-or")) orLine.hidden = false;
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || FAIL);
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function signInWithPasskey() {
  const options = await readJson(
    await fetch("/api/passkeys/login/options", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  let assertion;
  try {
    assertion = await startAuthentication({ optionsJSON: options });
  } catch {
    throw new Error(FAIL);
  }
  return readJson(
    await fetch("/api/passkeys/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(assertion),
    }),
  );
}

export async function enrollPasskey(request) {
  const options = await request("/api/passkeys/register/options", { method: "POST", body: {} });
  let credential;
  try {
    credential = await startRegistration({ optionsJSON: options });
  } catch (cause) {
    if (cause?.name === "InvalidStateError") throw new Error(ALREADY);
    throw new Error("Could not turn on fingerprint or face login.");
  }
  return request("/api/passkeys/register/verify", { method: "POST", body: credential });
}
