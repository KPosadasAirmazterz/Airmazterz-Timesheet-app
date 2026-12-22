import { onLanguageChange, t } from "./i18n.js";

const STORAGE_KEY = "airmazterz.theme";
const PREFS = ["light", "dark", "system"];

function readPref() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (PREFS.includes(stored)) return stored;
  } catch {
    // Private mode keeps the in-memory default.
  }
  return "system";
}

function systemDark() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function resolvedTheme(pref) {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return systemDark() ? "dark" : "light";
}

function paintThemeColor(theme) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#12151c" : "#f6f3ef");
}

export function applyTheme(pref = readPref()) {
  const next = PREFS.includes(pref) ? pref : "system";
  const theme = resolvedTheme(next);
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("data-theme-pref", next);
  paintThemeColor(theme);
  for (const select of document.querySelectorAll("[data-theme-select]")) {
    select.value = next;
  }
}

function savePref(pref) {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // The in-memory choice still applies for this page view.
  }
  applyTheme(pref);
}

function mountSwitch(host) {
  if (host.dataset.themeReady) return;
  host.dataset.themeReady = "1";
  const label = document.createElement("label");
  label.className = "theme-switch-label";
  const text = document.createElement("span");
  text.className = "sr-only";
  text.dataset.themeLabel = "1";
  text.textContent = t("Theme");
  const select = document.createElement("select");
  select.dataset.themeSelect = "1";
  select.setAttribute("aria-label", t("Theme"));
  for (const pref of PREFS) {
    const option = document.createElement("option");
    option.value = pref;
    option.textContent = t(pref === "light" ? "Light" : pref === "dark" ? "Dark" : "System");
    select.append(option);
  }
  select.value = readPref();
  select.addEventListener("change", () => savePref(select.value));
  label.append(text, select);
  host.append(label);
}

function paintLabels() {
  for (const node of document.querySelectorAll("[data-theme-label]")) node.textContent = t("Theme");
  for (const select of document.querySelectorAll("[data-theme-select]")) {
    select.setAttribute("aria-label", t("Theme"));
    for (const option of select.options) {
      option.textContent = t(option.value === "light" ? "Light" : option.value === "dark" ? "Dark" : "System");
    }
  }
}

function mountAll() {
  const hosts = [...document.querySelectorAll("[data-theme-switch]")];
  if (!hosts.length) {
    const fallback = document.createElement("div");
    fallback.className = "theme-switch theme-switch-float";
    fallback.dataset.themeSwitch = "1";
    document.body.append(fallback);
    hosts.push(fallback);
  }
  for (const host of hosts) mountSwitch(host);
  applyTheme();
  paintLabels();
}

applyTheme();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountAll);
else mountAll();

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (readPref() === "system") applyTheme("system");
});

onLanguageChange(() => paintLabels());
