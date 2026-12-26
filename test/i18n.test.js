import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { en, es, setLang, t, translateError } from "../public/i18n.js";

const pages = ["index.html", "dashboard.html", "portal.html", "admin-setup.html"];

function quotedCalls(source) {
  const keys = [];
  for (const match of source.matchAll(/\bt\(\s*"((?:\\.|[^"\\])*)"/g)) keys.push(match[1]);
  for (const match of source.matchAll(/\bt\(\s*'((?:\\.|[^'\\])*)'/g)) keys.push(match[1]);
  return keys;
}

test("the string table has a Spanish entry for every English key", () => {
  const enKeys = Object.keys(en);
  const esKeys = Object.keys(es);
  assert.deepEqual(esKeys.sort(), enKeys.sort());
  for (const key of enKeys) {
    assert.equal(en[key], key);
    assert.equal(typeof es[key], "string");
    assert.ok(es[key].trim().length > 0, key);
  }
});

test("the language toggle is on the crew page, the admin dashboard, and the company portal", () => {
  for (const page of pages) {
    const html = fs.readFileSync(new URL(`../public/${page}`, import.meta.url), "utf8");
    assert.match(html, /class="[^"]*\blang-toggle\b/, page);
  }
});

test("page copy and t() calls use keys that exist in both languages", () => {
  const keys = new Set();
  for (const page of pages) {
    const html = fs.readFileSync(new URL(`../public/${page}`, import.meta.url), "utf8");
    for (const match of html.matchAll(/\bdata-(?:i18n|i18n-placeholder|i18n-aria|title)="([^"]*)"/g)) {
      keys.add(match[1]);
    }
  }
  for (const file of ["app.js", "admin.js", "dashboard.js", "portal.js", "worker-quick.js", "activity-text.js", "invoice-view.js", "i18n.js", "passkey.js", "theme.js", "admin-setup.js"]) {
    const source = fs.readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8");
    for (const key of quotedCalls(source)) keys.add(key.replaceAll('\\"', '"'));
  }
  for (const key of keys) {
    assert.ok(Object.hasOwn(en, key), `missing English key: ${key}`);
    assert.ok(Object.hasOwn(es, key), `missing Spanish entry: ${key}`);
  }
});

test("Spanish is off until chosen, then server errors and the pay-rate status follow it", () => {
  assert.equal(t("Log in"), "Log in");
  assert.equal(translateError("Enter an hourly rate greater than 0 and at most 500."), "Enter an hourly rate greater than 0 and at most 500.");
  setLang("es");
  try {
    assert.equal(t("Saving..."), "Guardando...");
    assert.equal(t("Saved"), "Guardado");
    assert.equal(t("Hourly rate"), "Pago por hora");
    assert.equal(
      translateError("Enter an hourly rate greater than 0 and at most 500."),
      "Escribe un pago por hora mayor que 0 y de 500 como máximo.",
    );
    assert.equal(translateError("Too many attempts. Try again in 15 minutes."), "Demasiados intentos. Espera 15 minutos.");
    assert.equal(translateError("Username crew.one is already used."), "El usuario crew.one ya está en uso.");
    assert.equal(t("Signed in as {name}", { name: "Ana Ruiz" }), "Sesión de Ana Ruiz");
  } finally {
    setLang("en");
  }
  assert.equal(t("Log in"), "Log in");
});
