import { t } from "./i18n.js";

const ACTION_LABELS = {
  "proposal.upload": "Uploaded proposal",
  "proposal.add": "Added proposal",
  "proposal.remove": "Removed proposal",
  "company.create": "Created company",
  "company.update": "Edited company",
  "company.delete": "Deleted company",
  "company.archive": "Archived company",
  "company.unarchive": "Unarchived company",
  "company.attachment": "Uploaded file",
  "company.set_owner": "Changed owner",
  "company.portal": "Updated company login",
  "company.foreman_add": "Added foreman",
  "company.foreman_remove": "Removed foreman",
  "timesheet.approve": "Approved timesheet",
  "punch.correct": "Corrected hours",
  "punch.add": "Added missed punch",
  "mailbox.flag": "Flagged a problem",
  "mailbox.open": "Opened the week",
  "mailbox.handle": "Marked handled",
  "project.create": "Added job site",
  "project.assign": "Moved job site",
  "project.move": "Moved job site",
  "project.set_owner": "Changed owner",
  "employee.assign": "Updated assignment",
  "employee.set_pay_rate": "Saved hourly rate",
  "employee.set_lunch": "Saved lunch",
  "employee.create": "Added worker",
  "employee.note": "Added note",
  "employee.document": "Uploaded document",
  "admin.create": "Added admin",
  "admin.invite": "Created set-password link",
  "admin.setup": "Set password from invite",
  "employee.deactivate": "Deactivated worker",
  "employee.reactivate": "Reactivated worker",
  "employee.delete": "Deleted worker",
  "project.deactivate": "Deactivated job site",
  "project.delete": "Deleted job site",
  "admin.password": "Changed password",
  "employee.note": "Edited worker note",
  "api_key.create": "Created API key",
  "api_key.revoke": "Revoked API key",
  "passkey.revoke": "Revoked phone login",
  "invoice.csv": "Downloaded invoice CSV",
  "new_hire.view": "Viewed new-hire packet",
  "new_hire.reveal": "Showed a hidden number",
  "pin.reveal": "Showed a PIN",
  "ssn.reveal": "Showed last 4 of SSN",
  "w9.reveal": "Showed a W-9 TIN",
  "employee.signup": "Existing employee sign-up",
  "pin.change": "Changed PIN",
  "employee.pin": "Set a PIN",
  "company.foreman_pin": "Set a PIN",
  "company.foreman_reactivate": "Reactivated foreman",
  "new_hire.attach": "Attached new-hire packet",
  "new_hire.send": "Sent new-hire packet",
  "applicant.hire": "Approved and added to the roster",
  "retention.save": "Saved retention period",
  "retention.delete": "Deleted expired personal data",
};

const FIELD_LABELS = {
  name: "Name",
  username: "Username",
  contactName: "Contact",
  phone: "Phone",
  email: "Email",
  overtimeTerms: "Overtime terms",
  billRates: "Bill rates",
  proposalFile: "Proposal",
  filename: "File",
  textFound: "Text found",
  sizeBytes: "Size",
  error: "Error",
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
  attachmentId: "Attachment",
  documentId: "Document",
  projectName: "Project",
  foreman: "Foreman",
  login: "Login",
  credential: "PIN",
  inHouseForeman: "Airmazterz foreman",
  reason: "Reason",
  note: "Note",
  weekEnding: "Week ending",
  clockInAt: "Clock in",
  clockOutAt: "Clock out",
  siteLat: "Site latitude",
  siteLng: "Site longitude",
  geofenceRadiusFt: "Geofence radius (feet)",
  approvedBy: "Approved by",
  label: "Label",
  status: "Status",
  where: "Where",
  field: "Field",
  worker: "Worker",
  years: "Years",
};

const FIELD_ORDER = [
  "name",
  "username",
  "contactName",
  "phone",
  "email",
  "overtimeTerms",
  "billRates",
  "proposalFile",
  "filename",
  "textFound",
  "error",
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
  "attachmentId",
  "documentId",
  "projectName",
  "foreman",
  "login",
  "credential",
  "inHouseForeman",
  "reason",
  "note",
  "weekEnding",
  "clockInAt",
  "clockOutAt",
  "siteLat",
  "siteLng",
  "geofenceRadiusFt",
  "approvedBy",
  "label",
  "status",
  "where",
  "field",
  "worker",
];

const HIDDEN_KEYS = new Set(["id"]);

function normalizedKey(key) {
  return String(key).replace(/[_-]/g, "").toLowerCase();
}

export function isSecretKey(key) {
  const flat = normalizedKey(key);
  if (flat === "pin" || flat === "password" || flat === "token" || flat === "secret" || flat === "hash") return true;
  if (flat.includes("password") || flat.includes("token") || flat.endsWith("hash") || flat.endsWith("pin")) return true;
  if (flat.includes("ssn") || flat.includes("socialsecurity")) return true;
  if (flat.includes("accountnumber") || flat.includes("routingnumber") || flat === "routing") return true;
  if (flat === "dob" || flat.includes("dateofbirth") || flat.includes("birthdate")) return true;
  if (flat.includes("passport") || flat.includes("anumber") || flat === "i94" || flat.includes("i94number")) return true;
  if (flat.includes("ciphertext")) return true;
  return false;
}

export function isSecretValue(value) {
  return typeof value === "string" && /^\$2[aby]\$/.test(value);
}

export function actionLabel(action, entry) {
  if (action === "employee.deactivate" || action === "employee.delete") {
    const role = entry?.before?.role || entry?.after?.role;
    if (role === "admin" || role === "superadmin") return t(action === "employee.delete" ? "Deleted admin" : "Deactivated admin");
  }
  if (ACTION_LABELS[action]) return t(ACTION_LABELS[action]);
  if (typeof action !== "string" || !action.trim()) return t("Updated record");
  const words = action.replace(/[._-]+/g, " ").trim();
  if (!words) return t("Updated record");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function fieldLabel(key) {
  if (FIELD_LABELS[key]) return t(FIELD_LABELS[key]);
  const spaced = String(key)
    .replace(/[_-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim();
  if (!spaced) return t("Field");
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
    if (value == null || value === "") return t("Unassigned");
    return names.companies.get(value) || t("Unknown company");
  }
  if (key === "ownerId") {
    if (value == null || value === "") return t("No owner");
    return names.owners.get(value) || t("Unknown admin");
  }
  if (key === "active") {
    if (value == null || value === "") return t("No");
    return value === true || value === 1 || value === "yes" ? t("Yes") : t("No");
  }
  if (key === "status") {
    if (value === "active") return t("Active");
    if (value === "revoked") return t("Revoked");
    if (value === "open") return t("Open");
    if (value === "handled") return t("Handled");
  }
  if (key === "hourlyRate") {
    if (value == null || value === "") return "—";
    const number = Number(value);
    if (!Number.isFinite(number)) return String(value);
    return `$${number.toFixed(2)}`;
  }
  if (value == null || value === "") return "—";
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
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
