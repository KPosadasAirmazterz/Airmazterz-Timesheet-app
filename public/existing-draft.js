/** Draft for the existing-employee flow. PIN, last 4, and other secrets are never stored. */

const KEY = "airmazterz.existingEmployee";
const SECRET = /pin|password|last4|ssn|tin|ein|routing|accountnumber|secret|ciphertext/i;

function strip(value) {
  if (Array.isArray(value)) return value.map(strip);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET.test(key)) continue;
    out[key] = strip(item);
  }
  return out;
}

export function readDraft() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    return data && typeof data === "object" && !Array.isArray(data) ? strip(data) : {};
  } catch {
    return {};
  }
}

export function writeDraft(patch) {
  const next = strip({ ...readDraft(), ...strip(patch || {}) });
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* a full browser store should not block the form */
  }
  return next;
}

export function draftId() {
  const current = readDraft();
  if (typeof current.draftId === "string" && current.draftId) return current.draftId;
  const id = crypto.randomUUID();
  writeDraft({ draftId: id });
  return id;
}
