const ACTION_LABELS = {
  "company.create": "Created company",
  "company.update": "Edited company",
  "company.set_owner": "Changed owner",
  "project.create": "Added job site",
  "project.assign": "Moved job site",
  "project.move": "Moved job site",
  "project.set_owner": "Changed owner",
  "employee.create": "Added worker",
  "employee.note": "Added note",
  "employee.document": "Uploaded document",
  "admin.create": "Added admin",
  "employee.deactivate": "Deactivated worker",
  "employee.delete": "Deleted worker",
  "project.deactivate": "Deactivated job site",
  "project.delete": "Deleted job site",
  "admin.password": "Changed password",
};

const FIELD_LABELS = {
  name: "Name",
  username: "Username",
  contactName: "Contact",
  phone: "Phone",
  city: "City",
  address: "Address",
  companyId: "Company",
  ownerId: "Owner",
  role: "Role",
  active: "Active",
  hourlyRate: "Pay rate",
  effectiveDate: "Effective date",
  note: "Note",
  documentType: "Document type",
  filename: "File",
  contentType: "Type",
  sizeBytes: "Size",
  uploadedBy: "Uploaded by",
  documentId: "Document",
};

const FIELD_ORDER = [
  "name",
  "username",
  "contactName",
  "phone",
  "city",
  "address",
  "companyId",
  "ownerId",
  "role",
  "active",
  "hourlyRate",
  "effectiveDate",
  "note",
  "documentType",
  "filename",
  "contentType",
  "sizeBytes",
  "uploadedBy",
  "documentId",
];

const HIDDEN_KEYS = new Set(["id"]);

function normalizedKey(key) {
  return String(key).replace(/[_-]/g, "").toLowerCase();
}

export function isSecretKey(key) {
  const flat = normalizedKey(key);
  if (flat === "pin" || flat === "password" || flat === "token" || flat === "secret" || flat === "hash") return true;
  return flat.includes("password") || flat.includes("token") || flat.endsWith("hash") || flat.endsWith("pin");
}

export function isSecretValue(value) {
  return typeof value === "string" && /^\$2[aby]\$/.test(value);
}

export function actionLabel(action, entry) {
  if (action === "employee.deactivate" || action === "employee.delete") {
    const role = entry?.before?.role || entry?.after?.role;
    if (role === "admin") return action === "employee.delete" ? "Deleted admin" : "Deactivated admin";
  }
  if (ACTION_LABELS[action]) return ACTION_LABELS[action];
  if (typeof action !== "string" || !action.trim()) return "Updated record";
  const words = action.replace(/[._-]+/g, " ").trim();
  if (!words) return "Updated record";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function fieldLabel(key) {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const spaced = String(key)
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  if (!spaced) return "Field";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function nameIndex(directory) {
  const owners = new Map();
  const companies = new Map();
  const rememberOwner = (owner) => {
    if (owner?.id && owner.name) owners.set(owner.id, owner.name);
  };
  for (const admin of directory?.admins || []) rememberOwner(admin);
  for (const company of directory?.allCompanies || []) {
    if (company?.id && company.name) companies.set(company.id, company.name);
  }
  for (const company of directory?.companies || []) {
    if (company?.id && company.name) companies.set(company.id, company.name);
    rememberOwner(company.owner);
    for (const site of company.sites || []) rememberOwner(site.owner);
  }
  for (const site of directory?.unassigned || []) rememberOwner(site.owner);
  return { owners, companies };
}

function displayValue(key, value, names) {
  if (key === "companyId") {
    if (value == null || value === "") return "Unassigned";
    return names.companies.get(value) || "Unknown company";
  }
  if (key === "ownerId") {
    if (value == null || value === "") return "No owner";
    return names.owners.get(value) || "Unknown admin";
  }
  if (key === "active") {
    if (value == null || value === "") return "No";
    return value === true || value === 1 || value === "yes" ? "Yes" : "No";
  }
  if (key === "hourlyRate") {
    if (value == null || value === "") return "—";
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value);
    return `$${number.toFixed(2)}`;
  }
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return String(value);
}

function orderedKeys(keys) {
  const list = [...keys];
  const rank = (key) => {
    const index = FIELD_ORDER.indexOf(key);
    return index === -1 ? FIELD_ORDER.length : index;
  };
  return list.sort((a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b)));
}

function visibleKeys(record) {
  return Object.keys(record || {}).filter((key) => !HIDDEN_KEYS.has(key) && !isSecretKey(key));
}

function blank(key, value) {
  if (key === "companyId" || key === "ownerId" || key === "active") return false;
  return value == null || value === "";
}

function valueLines(record, names) {
  const lines = [];
  for (const key of orderedKeys(visibleKeys(record))) {
    if (isSecretValue(record[key]) || blank(key, record[key])) continue;
    lines.push(`${fieldLabel(key)}: ${displayValue(key, record[key], names)}`);
  }
  return lines;
}

function sameValue(left, right) {
  if (left == null || left === "") return right == null || right === "";
  return left === right;
}

function diffLines(before, after, names) {
  const left = before && typeof before === "object" ? before : {};
  const right = after && typeof after === "object" ? after : {};
  const lines = [];
  for (const key of orderedKeys(new Set([...visibleKeys(left), ...visibleKeys(right)]))) {
    if (isSecretValue(left[key]) || isSecretValue(right[key])) continue;
    if (sameValue(left[key], right[key])) continue;
    const oldText = displayValue(key, left[key], names);
    const newText = displayValue(key, right[key], names);
    if (oldText === newText) continue;
    lines.push(`${fieldLabel(key)}: ${oldText} → ${newText}`);
  }
  return lines;
}

export function activityChanges(entry, names = { owners: new Map(), companies: new Map() }) {
  const before = entry?.before;
  const after = entry?.after;
  if (before == null && after != null) return valueLines(after, names);
  if (before != null && after == null) return valueLines(before, names);
  return diffLines(before, after, names);
}

function targetName(entry) {
  const name = entry?.after?.name || entry?.before?.name;
  return typeof name === "string" ? name.trim() : "";
}

export function activitySummary(entry, names) {
  const label = actionLabel(entry?.action, entry);
  const name = targetName(entry);
  const title = name ? `${label} · ${name}` : label;
  const meta = [entry?.actor, entry?.centralTime].filter(Boolean).join(" · ");
  return {
    label,
    title,
    name,
    meta,
    lines: activityChanges(entry, names),
  };
}

export function redactRecord(value) {
  if (Array.isArray(value)) return value.map(redactRecord);
  if (!value || typeof value !== "object") {
    return isSecretValue(value) ? "[redacted]" : value;
  }
  const clean = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSecretKey(key)) continue;
    clean[key] = isSecretValue(item) ? "[redacted]" : redactRecord(item);
  }
  return clean;
}
