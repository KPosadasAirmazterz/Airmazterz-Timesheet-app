import crypto from "node:crypto";
import { centralStamp } from "./audit.js";
import { clientKeyFromRequest } from "./auth.js";
import { viewW9 } from "./existing-employee.js";
import { applicationHasPacket } from "./new-hire.js";
import { isValidISODate } from "./time.js";

/** Public applications. No login is created. The application row has no SSN or bank number; those live only in the encrypted new-hire packet. */

export const APPLY_LIMIT = 8;
export const APPLY_WINDOW_MS = 15 * 60 * 1000;

export const POSITIONS = [
  "Commercial HVAC",
  "Sheet Metal",
  "Pipefitting",
  "Plumbing",
  "Electrical",
  "Welding",
  "Concrete",
  "Carpentry",
  "Drywall",
  "Masonry",
  "Class A CDL Driver",
  "Heavy Equipment Operator",
  "General Labor",
  "Other",
];

export const STATES = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI",
  "WY",
];

const TOP_FIELDS = [
  "position",
  "positionOther",
  "yearsExperience",
  "ownTools",
  "driversLicense",
  "certifications",
  "willingToTravel",
  "preferredLanguage",
  "fullName",
  "phone",
  "email",
  "city",
  "state",
  "address1",
  "address2",
  "zip",
  "availabilityStart",
  "workHistory",
  "references",
  "emergency",
  "consent",
];

const HISTORY_FIELDS = ["company", "role", "dates", "duties"];
const REFERENCE_FIELDS = ["name", "phone", "relationship", "company"];
const EMERGENCY_FIELDS = ["name", "relationship", "phone"];

const BLOCKED_KEYS = new Set([
  "ssn",
  "socialsecurity",
  "socialsecuritynumber",
  "dateofbirth",
  "dob",
  "birthdate",
  "birthday",
  "bank",
  "bankaccount",
  "bankaccountnumber",
  "routing",
  "routingnumber",
  "accountnumber",
  "passport",
  "passportnumber",
  "driverslicensenumber",
  "licensenumber",
  "idnumber",
  "nationalid",
  "taxid",
  "itin",
]);

const TOOL_LABELS = { yes: "Yes", partial: "Some", no: "No" };
const YES_NO_LABELS = { yes: "Yes", no: "No" };
const LANGUAGE_LABELS = { english: "English", spanish: "Spanish" };

const buckets = new Map();

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

export function allowApplication(key, now = Date.now()) {
  const recent = (buckets.get(key) || []).filter((time) => now - time < APPLY_WINDOW_MS);
  if (recent.length >= APPLY_LIMIT) {
    buckets.set(key, recent);
    const retryAfterMs = APPLY_WINDOW_MS - (now - recent[0]);
    return { ok: false, retryAfter: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
  }
  recent.push(now);
  buckets.set(key, recent);
  return { ok: true };
}

function keyName(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function assertNoBlockedKeys(value) {
  if (Array.isArray(value)) {
    for (const item of value) assertNoBlockedKeys(item);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const key of Object.keys(value)) {
    if (BLOCKED_KEYS.has(keyName(key))) {
      fail(400, "That detail is not part of this application.");
    }
    assertNoBlockedKeys(value[key]);
  }
}

function assertFields(object, allowed) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail(400, `Unknown field: ${String(key).slice(0, 40)}`);
  }
}

function plainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, `${label} is invalid.`);
  return value;
}

function cleanText(value, label, max, { required = true } = {}) {
  if (value == null || value === "") {
    if (!required) return "";
    fail(400, `${label} is required.`);
  }
  if (typeof value !== "string") fail(400, `${label} is invalid.`);
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) {
    if (!required) return "";
    fail(400, `${label} is required.`);
  }
  if (cleaned.length > max) fail(400, `${label} must be ${max} characters or fewer.`);
  return cleaned;
}

function oneOf(value, allowed, message) {
  if (typeof value !== "string" || !allowed.includes(value)) fail(400, message);
  return value;
}

export function normalizePhone(value, label) {
  if (typeof value !== "string" || !value.trim()) fail(400, `${label} is required.`);
  const digits = value.replace(/\D/g, "");
  let national = digits;
  if (national.length === 11 && national.startsWith("1")) national = national.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) {
    fail(400, `${label} must be a 10-digit US phone number.`);
  }
  return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
}

function normalizeEmail(value) {
  if (typeof value !== "string") fail(400, "Email is required.");
  const cleaned = value.trim().toLowerCase();
  if (!cleaned) fail(400, "Email is required.");
  if (cleaned.length > 120 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(cleaned)) {
    fail(400, "Enter a valid email address.");
  }
  return cleaned;
}

function positionLabel(position, other) {
  if (position === "Other" && other) return `Other: ${other}`;
  return position;
}

function readHistory(body) {
  const history = body.workHistory == null ? [] : body.workHistory;
  if (!Array.isArray(history) || history.length > 3) {
    fail(400, "Work history can include up to three employers.");
  }
  return history.map((entry, index) => {
    const row = plainObject(entry, `Employer ${index + 1}`);
    assertFields(row, HISTORY_FIELDS);
    return {
      company: cleanText(row.company, `Employer ${index + 1} company`, 80),
      role: cleanText(row.role, `Employer ${index + 1} role`, 80),
      dates: cleanText(row.dates, `Employer ${index + 1} dates`, 40),
      duties: cleanText(row.duties, `Employer ${index + 1} duties`, 400),
    };
  });
}

function readEmergency(body) {
  const row = plainObject(body.emergency, "Emergency contact");
  assertFields(row, EMERGENCY_FIELDS);
  return {
    name: cleanText(row.name, "Emergency contact name", 80),
    relationship: cleanText(row.relationship, "Emergency contact relationship", 40),
    phone: normalizePhone(row.phone, "Emergency contact phone"),
  };
}

function readReferences(body) {
  const references = body.references == null ? [] : body.references;
  if (!Array.isArray(references) || references.length > 3) {
    fail(400, "References can include up to three people.");
  }
  return references.map((entry, index) => {
    const row = plainObject(entry, `Reference ${index + 1}`);
    assertFields(row, REFERENCE_FIELDS);
    return {
      name: cleanText(row.name, `Reference ${index + 1} name`, 80),
      phone: normalizePhone(row.phone, `Reference ${index + 1} phone`),
      relationship: cleanText(row.relationship, `Reference ${index + 1} relationship`, 40),
      company: cleanText(row.company, `Reference ${index + 1} company`, 80),
    };
  });
}

export function saveApplication(db, body, now = new Date()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Application could not be read.");
  assertNoBlockedKeys(body);
  assertFields(body, TOP_FIELDS);

  const position = oneOf(body.position, POSITIONS, "Choose a position.");
  let positionOther = "";
  if (position === "Other") {
    positionOther = cleanText(body.positionOther, "Describe the other work", 80);
  } else if (typeof body.positionOther === "string" && body.positionOther.trim()) {
    fail(400, "Other work is only used when the position is Other.");
  } else if (body.positionOther != null && typeof body.positionOther !== "string") {
    fail(400, "Other work is invalid.");
  }

  if (typeof body.yearsExperience !== "number" || !Number.isInteger(body.yearsExperience)) {
    fail(400, "Years of experience must be a whole number from 0 to 60.");
  }
  if (body.yearsExperience < 0 || body.yearsExperience > 60) {
    fail(400, "Years of experience must be a whole number from 0 to 60.");
  }

  const ownTools = oneOf(body.ownTools, ["yes", "partial", "no"], "Say whether you have your own tools.");
  const driversLicense = oneOf(
    body.driversLicense,
    ["yes", "no"],
    "Say whether you have a valid driver's license and reliable transportation.",
  );
  const certifications = cleanText(body.certifications ?? "", "Licenses or certifications", 500, { required: false });
  const willingToTravel = oneOf(body.willingToTravel, ["yes", "no"], "Say whether you are willing to travel.");
  const preferredLanguage = oneOf(
    body.preferredLanguage,
    ["english", "spanish"],
    "Choose English or Spanish.",
  );
  const fullName = cleanText(body.fullName, "Full name", 80);
  if (!/[A-Za-z]/.test(fullName)) fail(400, "Full name is required.");
  const phone = normalizePhone(body.phone, "Phone");
  const email = normalizeEmail(body.email);
  const city = cleanText(body.city, "City", 60);
  if (!/^[A-Za-z][A-Za-z .'-]*$/.test(city)) fail(400, "City is invalid.");
  const state = typeof body.state === "string" ? body.state.trim().toUpperCase() : "";
  if (!STATES.includes(state)) fail(400, "Choose a state.");
  if (!isValidISODate(body.availabilityStart)) fail(400, "Availability start date is not a real date.");
  const year = Number(String(body.availabilityStart).slice(0, 4));
  if (year < 2020 || year > 2100) fail(400, "Availability start date is not a real date.");
  const address1 = cleanText(body.address1, "Street address", 80);
  const address2 = cleanText(body.address2 ?? "", "Apartment", 40, { required: false });
  const zip = cleanText(body.zip, "ZIP code", 10);
  if (!/^\d{5}(-\d{4})?$/.test(zip)) fail(400, "ZIP code must be a 5-digit ZIP code.");
  const workHistory = readHistory(body);
  const references = readReferences(body);
  const emergency = readEmergency(body);
  if (body.consent !== true) fail(400, "Confirm that the information is accurate.");

  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  db.prepare(
    `INSERT INTO applications (
       id, created_at, position, position_other, years_experience, own_tools,
       drivers_license, certifications, willing_to_travel, preferred_language,
       full_name, phone, email, city, state, address1, address2, postal_zip, availability_start,
       work_history_json, references_json, emergency_name, emergency_relationship, emergency_phone, consent
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  ).run(
    id,
    createdAt,
    position,
    positionOther,
    body.yearsExperience,
    ownTools,
    driversLicense,
    certifications,
    willingToTravel,
    preferredLanguage,
    fullName,
    phone,
    email,
    city,
    state,
    address1,
    address2,
    zip,
    body.availabilityStart,
    JSON.stringify(workHistory),
    JSON.stringify(references),
    emergency.name,
    emergency.relationship,
    emergency.phone,
  );

  return { id, createdAt };
}

function minutesLeft(retryAfterSeconds) {
  return Math.max(1, Math.ceil(retryAfterSeconds / 60));
}

/**
 * Count every attempt, including ones that fail validation, so a script cannot
 * hammer the form. The limit is in memory, per client address, same idea as
 * the agent call limit and the login lockout window.
 */
export function receiveApplication(db, req, body, now = new Date()) {
  const gate = allowApplication(clientKeyFromRequest(req), now.getTime());
  if (!gate.ok) {
    const minutes = minutesLeft(gate.retryAfter);
    return {
      status: 429,
      retryAfter: gate.retryAfter,
      body: {
        error: `Too many applications from this address. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      },
    };
  }
  const saved = saveApplication(db, body, now);
  return {
    status: 201,
    body: {
      ok: true,
      id: saved.id,
      message: "Thanks. We received your application. You can close this page.",
    },
  };
}

function listItem(row) {
  return {
    id: row.id,
    position: positionLabel(row.position, row.position_other),
    yearsExperience: row.years_experience,
    fullName: row.full_name,
    phone: row.phone,
    submittedAt: row.created_at,
    submittedCentral: centralStamp(new Date(row.created_at)),
    hasPacket: row.has_packet === 1,
    hired: Boolean(row.hired_at),
    source: row.source || "applicant",
  };
}

export function listApplicants(db, limit = 200) {
  const capped = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const rows = db
    .prepare(
      `SELECT a.id, a.created_at, a.position, a.position_other, a.years_experience, a.full_name, a.phone,
              a.hired_at, a.source,
              CASE WHEN p.id IS NULL THEN 0 ELSE 1 END AS has_packet
       FROM applications a
       LEFT JOIN new_hire_packets p ON p.application_id = a.id
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT ?`,
    )
    .all(capped);
  return { applicants: rows.map(listItem) };
}

function detail(row) {
  return {
    id: row.id,
    submittedAt: row.created_at,
    submittedCentral: centralStamp(new Date(row.created_at)),
    position: row.position,
    positionOther: row.position_other,
    positionLabel: positionLabel(row.position, row.position_other),
    yearsExperience: row.years_experience,
    ownTools: row.own_tools,
    ownToolsLabel: TOOL_LABELS[row.own_tools] || row.own_tools,
    driversLicense: row.drivers_license,
    driversLicenseLabel: YES_NO_LABELS[row.drivers_license] || row.drivers_license,
    certifications: row.certifications,
    willingToTravel: row.willing_to_travel,
    willingToTravelLabel: YES_NO_LABELS[row.willing_to_travel] || row.willing_to_travel,
    preferredLanguage: row.preferred_language,
    preferredLanguageLabel: LANGUAGE_LABELS[row.preferred_language] || row.preferred_language,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    city: row.city,
    state: row.state,
    address1: row.address1,
    address2: row.address2,
    zip: row.postal_zip,
    cityState: `${row.city}, ${row.state}`,
    emergency: {
      name: row.emergency_name,
      relationship: row.emergency_relationship,
      phone: row.emergency_phone,
    },
    availabilityStart: row.availability_start,
    workHistory: JSON.parse(row.work_history_json),
    references: JSON.parse(row.references_json),
    consent: row.consent === 1,
    hired: Boolean(row.hired_at),
    workerId: row.hired_employee_id || null,
  };
}

export function getApplicant(db, id) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) fail(404, "Applicant not found.");
  const row = db.prepare("SELECT * FROM applications WHERE id = ?").get(id);
  if (!row) fail(404, "Applicant not found.");
  const employeeId = row.hired_employee_id || row.pending_employee_id || null;
  const employee = employeeId
    ? db.prepare("SELECT display_name AS name, username, ssn_last4_ciphertext FROM employees WHERE id = ?").get(employeeId)
    : null;
  return {
    ...detail(row),
    hasPacket: applicationHasPacket(db, row.id),
    workerName: employee?.name || "",
    source: row.source || "applicant",
    employeeId,
    username: employee?.username || "",
    hasLast4: Boolean(employee?.ssn_last4_ciphertext),
    w9: employeeId ? viewW9(db, employeeId) : null,
  };
}
