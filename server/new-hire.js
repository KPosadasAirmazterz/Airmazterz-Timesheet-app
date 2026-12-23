import crypto from "node:crypto";
import { commitNewEmployee, nextEmployeeUsername, prepareNewEmployee, setWorkerAssignment } from "./accounts.js";
import { adminActor, centralStamp, recordAdminAudit } from "./audit.js";
import { addSignupNotice, closeSignupNotices, mailboxJobLabel } from "./mailbox.js";
import { randomPin } from "./pin-store.js";
import {
  decryptString,
  encryptString,
  MASKED_DATE,
  maskSsn,
  maskTail,
  routingChecksumOk,
} from "./field-crypto.js";
import { isValidISODate } from "./time.js";
import { resolveTrade, splitTrade, workerTradeFromApplication } from "./trades.js";

/**
 * New-hire packet saved with a public application.
 * The admin Records screen keeps personal records for the saved period.
 * That period starts at 4 years and can be changed. Form I-9 is not removed
 * before the later of 3 years after the hire date or 1 year after employment
 * ends. Patrick or a lawyer should confirm the period.
 *
 * Company clauses (direct deposit, at-will, and truthful information) were
 * approved by Patrick Mireles, per Kevin, on Dec 15, 2026. The sentences live
 * in public/hire-content.js. Airmazterz has no employee handbook.
 * The signature is a PNG drawn by the worker. signed_at is set on the server.
 * ack_handbook stays in the table so an older packet that stored it still opens.
 */

export const HIRE_LINK_MS = 7 * 24 * 60 * 60 * 1000;
export const ACK_VERSION = "2026-12-15";
export const MAX_SIGNATURE_BYTES = 200 * 1024;
export const W4_REVISION = "2026";
export const I9_REVISION = "01/20/25";
export const CHILD_CREDIT_CENTS = 220_000;
export const OTHER_DEPENDENT_CENTS = 50_000;
const TAX_CLASSES = new Set(["individual", "llc", "c_corp", "s_corp", "partnership"]);
const TAX_LABELS = {
  individual: "Individual / sole proprietor",
  llc: "LLC",
  c_corp: "C Corporation",
  s_corp: "S Corporation",
  partnership: "Partnership",
};

const STATES = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI",
  "WY",
];

const PACKET_FIELDS = [
  "firstName",
  "middleInitial",
  "lastName",
  "otherLastNames",
  "address1",
  "address2",
  "city",
  "state",
  "zip",
  "ssn",
  "w9",
  "i9",
  "directDeposit",
  "emergency",
  "acknowledgements",
  "signaturePng",
  "trade",
  "tradeOther",
];

const W9_FIELDS = ["businessName", "taxClass", "certified"];

const I9_FIELDS = [
  "dateOfBirth",
  "citizenship",
  "workAuthorizationUntil",
  "document",
  "aNumber",
  "i94Number",
  "passportNumber",
  "passportCountry",
  "preparerUsed",
  "preparerFirstName",
  "preparerLastName",
  "preparerAddress1",
  "preparerAddress2",
  "preparerCity",
  "preparerState",
  "preparerZip",
  "preparerSignature",
];

const DEPOSIT_FIELDS = ["payMethod", "bankName", "routingNumber", "accountNumber", "accountType", "acknowledged"];
const PAY_METHODS = new Set(["direct_deposit", "check_mail", "check_pickup"]);
const ACK_FIELDS = ["atWill", "truthful"];
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EMERGENCY_FIELDS = ["name", "relationship", "phone"];

const FILING = new Set(["single", "married_joint", "head"]);
const STEP2 = new Set(["none", "estimator", "worksheet", "two_jobs"]);
const CITIZENSHIP = new Set(["citizen", "noncitizen_national", "permanent_resident", "authorized_alien"]);
const DOCUMENTS = new Set(["none", "a_number", "i94", "passport"]);

const REVEAL_FIELDS = {
  ssn: { column: "ssn_ciphertext", label: "Social Security number, ITIN, or EIN", format: "tin" },
  dateOfBirth: { column: "dob_ciphertext", label: "Date of birth", format: "date" },
  routingNumber: { column: "routing_ciphertext", label: "Routing number", format: "text" },
  accountNumber: { column: "account_ciphertext", label: "Account number", format: "text" },
  aNumber: { column: "a_number_ciphertext", label: "A-Number", format: "text" },
  i94Number: { column: "i94_ciphertext", label: "I-94 number", format: "text" },
  passportNumber: { column: "passport_ciphertext", label: "Foreign passport number", format: "text" },
};

const PACKET_SQL = `
  SELECT p.*, a.full_name, a.phone AS application_phone, a.email AS application_email,
         a.hired_at, a.position AS application_position, a.position_other AS application_position_other,
         a.source AS application_source,
         e.display_name AS employee_name, e.pending_approval AS employee_pending, e.trade AS employee_trade
  FROM new_hire_packets p
  JOIN applications a ON a.id = p.application_id
  LEFT JOIN employees e ON e.id = p.employee_id
`;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function assertFields(object, allowed) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail(400, `Unknown field: ${String(key).slice(0, 40)}`);
  }
}

function plainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(400, `${label} could not be read.`);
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

function personName(value, label, max, { required = true } = {}) {
  const cleaned = cleanText(value, label, max, { required });
  if (!cleaned) return "";
  if (!/^[A-Za-z][A-Za-z .'-]*$/.test(cleaned)) fail(400, `${label} is invalid.`);
  return cleaned;
}

function flag(value, label) {
  if (typeof value !== "boolean") fail(400, `${label} is invalid.`);
  return value;
}

function normalizePhone(value, label) {
  if (typeof value !== "string" || !value.trim()) fail(400, `${label} is required.`);
  const digits = value.replace(/\D/g, "");
  let national = digits;
  if (national.length === 11 && national.startsWith("1")) national = national.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) {
    fail(400, `${label} must be a 10-digit US phone number.`);
  }
  return `(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`;
}

function readState(value, label) {
  const state = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!STATES.includes(state)) fail(400, `Choose a state for ${label}.`);
  return state;
}

function readZip(value, label) {
  const zip = cleanText(value, label, 10);
  if (!/^\d{5}(-\d{4})?$/.test(zip)) fail(400, `${label} must be a 5-digit ZIP code.`);
  return zip;
}

function chicagoDate(now) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function moneyToCents(value, label) {
  if (value == null || value === "") return 0;
  const text = typeof value === "number"
    ? String(value)
    : typeof value === "string"
      ? value.replace(/[$,\s]/g, "")
      : null;
  if (text == null || !/^\d+(\.\d{1,2})?$/.test(text)) fail(400, `${label} must be dollars and cents.`);
  const [dollars, fraction = ""] = text.split(".");
  const cents = Number(dollars) * 100 + Number((fraction + "00").slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents > 100_000_000) fail(400, `${label} must be dollars and cents.`);
  return cents;
}

function wholeCount(value, label) {
  if (value == null || value === "") return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 15) {
    fail(400, `${label} must be a whole number from 0 to 15.`);
  }
  return value;
}

function normalizeTin(value) {
  if (value == null || value === "") return "";
  if (typeof value !== "string") fail(400, "TIN must be 9 numbers.");
  const digits = value.replace(/\D/g, "");
  if (!digits) return "";
  if (!/^\d{9}$/.test(digits) || /^0+$/.test(digits)) fail(400, "TIN must be 9 numbers.");
  return digits;
}

function formatTin(digits) {
  const d = String(digits).replace(/\D/g, "");
  if (d.length !== 9) return d;
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}

function normalizeRouting(value) {
  if (typeof value !== "string") fail(400, "Enter a 9-digit routing number.");
  const digits = value.replace(/\D/g, "");
  if (!/^\d{9}$/.test(digits) || !routingChecksumOk(digits)) fail(400, "Enter a valid 9-digit routing number.");
  return digits;
}

function normalizeAccount(value) {
  if (typeof value !== "string") fail(400, "Account number is required.");
  const digits = value.replace(/[\s-]/g, "");
  if (!/^\d{4,17}$/.test(digits)) fail(400, "Account number must be 4 to 17 digits.");
  return digits;
}

function normalizeANumber(value) {
  if (typeof value !== "string") fail(400, "Enter the A-Number.");
  const cleaned = value.replace(/[\s-]/g, "");
  const digits = cleaned.replace(/^[Aa]/, "");
  if (!/^\d{7,9}$/.test(digits) || /^0+$/.test(digits)) fail(400, "Enter the A-Number.");
  return `A${digits}`;
}

function normalizeI94(value) {
  if (typeof value !== "string") fail(400, "Enter the I-94 admission number.");
  const cleaned = value.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{11}$/.test(cleaned)) fail(400, "Enter the I-94 admission number.");
  return cleaned;
}

function normalizePassport(value) {
  if (typeof value !== "string") fail(400, "Enter the foreign passport number.");
  const cleaned = value.replace(/[\s-]/g, "").toUpperCase();
  if (!/^[A-Z0-9]{6,12}$/.test(cleaned)) fail(400, "Enter the foreign passport number.");
  return cleaned;
}

function optionalBlank(value, label, max, pattern) {
  const cleaned = cleanText(value ?? "", label, max, { required: false });
  if (cleaned && pattern && !pattern.test(cleaned)) fail(400, `${label} is invalid.`);
  return cleaned;
}

function readW9(body) {
  const w9 = plainObject(body.w9, "1099 / W-9");
  assertFields(w9, W9_FIELDS);
  const businessName = cleanText(w9.businessName ?? "", "Business name", 80, { required: false });
  if (typeof w9.taxClass !== "string" || !TAX_CLASSES.has(w9.taxClass)) {
    fail(400, "Choose a tax classification.");
  }
  return {
    businessName,
    taxClass: w9.taxClass,
    certified: w9.certified === true,
  };
}

function readI9(body, now) {
  const i9 = plainObject(body.i9, "Form I-9");
  assertFields(i9, I9_FIELDS);
  if (!isValidISODate(i9.dateOfBirth)) fail(400, "Date of birth is not a real date.");
  const today = chicagoDate(now);
  if (i9.dateOfBirth < "1920-01-01") fail(400, "Date of birth is not a real date.");
  if (i9.dateOfBirth > today) fail(400, "Date of birth cannot be in the future.");
  if (typeof i9.citizenship !== "string" || !CITIZENSHIP.has(i9.citizenship)) {
    fail(400, "Choose a citizenship or immigration status.");
  }
  const until = i9.workAuthorizationUntil == null ? "" : i9.workAuthorizationUntil;
  if (until !== "") {
    if (!isValidISODate(until) || until < "1990-01-01" || until > "2100-12-31") {
      fail(400, "Work authorization date is not a real date.");
    }
  }
  const document = i9.document == null || i9.document === "" ? "none" : i9.document;
  if (typeof document !== "string" || !DOCUMENTS.has(document)) {
    fail(400, "Choose the work-authorization number from Section 1.");
  }
  const aNumber = optionalBlank(i9.aNumber, "A-Number", 12);
  const i94Number = optionalBlank(i9.i94Number, "I-94 number", 14);
  const passportNumber = optionalBlank(i9.passportNumber, "Foreign passport number", 14);
  const passportCountry = personName(i9.passportCountry ?? "", "Passport country", 56, { required: false });

  let storedA = "";
  let storedI94 = "";
  let storedPassport = "";
  let storedCountry = "";
  let storedUntil = "";

  if (i9.citizenship === "citizen" || i9.citizenship === "noncitizen_national") {
    if (document !== "none" || aNumber || i94Number || passportNumber || passportCountry || until) {
      fail(400, "That ID number does not belong with the status you chose.");
    }
  } else if (i9.citizenship === "permanent_resident") {
    if (document !== "a_number" || i94Number || passportNumber || passportCountry || until) {
      fail(400, "A lawful permanent resident enters a USCIS A-Number.");
    }
    storedA = normalizeANumber(aNumber);
  } else {
    storedUntil = until;
    if (document === "a_number") {
      if (i94Number || passportNumber || passportCountry) fail(400, "Enter one number for the noncitizen authorized to work.");
      storedA = normalizeANumber(aNumber);
    } else if (document === "i94") {
      if (aNumber || passportNumber || passportCountry) fail(400, "Enter one number for the noncitizen authorized to work.");
      storedI94 = normalizeI94(i94Number);
    } else if (document === "passport") {
      if (aNumber || i94Number) fail(400, "Enter one number for the noncitizen authorized to work.");
      storedPassport = normalizePassport(passportNumber);
      storedCountry = personName(i9.passportCountry, "Passport country", 56);
    } else {
      fail(400, "Enter one number for the noncitizen authorized to work: A-Number, I-94, or foreign passport.");
    }
  }

  const preparerUsed = flag(i9.preparerUsed, "Preparer or translator");
  const preparer = {
    used: preparerUsed,
    firstName: "",
    lastName: "",
    address1: "",
    address2: "",
    city: "",
    state: "",
    zip: "",
    signature: "",
  };
  if (!preparerUsed) {
    const leftover = [
      i9.preparerFirstName,
      i9.preparerLastName,
      i9.preparerAddress1,
      i9.preparerAddress2,
      i9.preparerCity,
      i9.preparerState,
      i9.preparerZip,
      i9.preparerSignature,
    ].some((item) => typeof item === "string" && item.trim());
    if (leftover) fail(400, "Preparer details are only used when someone helped you.");
  } else {
    preparer.firstName = personName(i9.preparerFirstName, "Preparer first name", 40);
    preparer.lastName = personName(i9.preparerLastName, "Preparer last name", 40);
    preparer.address1 = cleanText(i9.preparerAddress1, "Preparer street", 80);
    preparer.address2 = optionalBlank(i9.preparerAddress2, "Preparer apartment", 40);
    preparer.city = personName(i9.preparerCity, "Preparer city", 60);
    preparer.state = readState(i9.preparerState, "the preparer");
    preparer.zip = readZip(i9.preparerZip, "Preparer ZIP code");
    preparer.signature = cleanText(i9.preparerSignature, "Preparer signature", 80);
    if (!/[A-Za-z]/.test(preparer.signature)) fail(400, "Preparer signature is invalid.");
    if (!preparer.signature.toLowerCase().includes(preparer.lastName.toLowerCase())) {
      fail(400, "The preparer signature must include the preparer's last name.");
    }
  }

  return {
    dateOfBirth: i9.dateOfBirth,
    citizenship: i9.citizenship,
    workAuthorizationUntil: storedUntil,
    document: i9.citizenship === "authorized_alien" || i9.citizenship === "permanent_resident" ? document : "none",
    aNumber: storedA,
    i94Number: storedI94,
    passportNumber: storedPassport,
    passportCountry: storedCountry,
    preparer,
  };
}

function emptyPayMethod(payMethod) {
  return {
    payMethod,
    bankName: "",
    routingNumber: "",
    accountNumber: "",
    accountType: "",
    depositAck: 0,
  };
}

function readDeposit(body) {
  const deposit = plainObject(body.directDeposit, "Direct deposit");
  assertFields(deposit, DEPOSIT_FIELDS);
  if (!PAY_METHODS.has(deposit.payMethod)) fail(400, "Choose how you want to be paid.");
  if (deposit.payMethod !== "direct_deposit") return emptyPayMethod(deposit.payMethod);
  const bankName = cleanText(deposit.bankName, "Bank name", 80);
  if (!/^[A-Za-z0-9][A-Za-z0-9 .,&'-]*$/.test(bankName)) fail(400, "Bank name is invalid.");
  const routingNumber = normalizeRouting(deposit.routingNumber);
  const accountNumber = normalizeAccount(deposit.accountNumber);
  if (deposit.accountType !== "checking" && deposit.accountType !== "savings") {
    fail(400, "Choose checking or savings.");
  }
  if (deposit.acknowledged !== true) fail(400, "Check the direct-deposit authorization.");
  return {
    payMethod: deposit.payMethod,
    bankName,
    routingNumber,
    accountNumber,
    accountType: deposit.accountType,
    depositAck: 1,
  };
}

function readSignaturePng(value) {
  if (value == null || value === "") fail(400, "Signature is required.");
  if (typeof value !== "string" || !value.startsWith("data:image/png;base64,")) {
    fail(400, "The signature must be a PNG image.");
  }
  const encoded = value.slice("data:image/png;base64,".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    fail(400, "The signature must be a PNG image.");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length < PNG_MAGIC.length || !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
    fail(400, "The signature must be a PNG image.");
  }
  if (bytes.length > MAX_SIGNATURE_BYTES) fail(400, "The signature image must be a PNG under 200 KB.");
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

export function readPacket(packet, application, now = new Date()) {
  if (packet == null) fail(400, "New-hire paperwork is required.");
  const body = plainObject(packet, "New-hire paperwork");
  assertFields(body, PACKET_FIELDS);
  const firstName = personName(body.firstName, "First name", 40);
  const middleInitial = optionalBlank(body.middleInitial, "Middle initial", 1, /^[A-Za-z]$/);
  const lastName = personName(body.lastName, "Last name", 40);
  const otherLastNames = personName(body.otherLastNames ?? "", "Other last names", 80, { required: false });
  if (!application) fail(400, "New-hire paperwork could not be read.");
  const address1 = cleanText(body.address1, "Street address", 80);
  const address2 = optionalBlank(body.address2, "Apartment", 40);
  const city = personName(body.city, "City", 60);
  const state = readState(body.state, "the mailing address");
  if (city.toLowerCase() !== String(application.city || "").toLowerCase()) {
    fail(400, "City on the tax form must match the application.");
  }
  if (state !== application.state) fail(400, "State on the tax form must match the application.");
  const zip = readZip(body.zip, "ZIP code");
  const ssn = normalizeTin(body.ssn);
  const w9 = readW9(body);
  const i9 = readI9(body, now);
  const deposit = readDeposit(body);
  const bankName = deposit.bankName;
  const routingNumber = deposit.routingNumber;
  const accountNumber = deposit.accountNumber;
  const acknowledgements = plainObject(body.acknowledgements, "Acknowledgements");
  assertFields(acknowledgements, ACK_FIELDS);
  if (acknowledgements.atWill !== true) fail(400, "Check the at-will acknowledgement.");
  if (acknowledgements.truthful !== true) fail(400, "Check the acknowledgement that your information is true.");
  const signaturePng = readSignaturePng(body.signaturePng);
  const trade = readOptionalTrade(body.trade, body.tradeOther);
  const emergency = plainObject(body.emergency, "Emergency contact");
  assertFields(emergency, EMERGENCY_FIELDS);
  const emergencyName = personName(emergency.name, "Emergency contact name", 80);
  const emergencyRelationship = cleanText(emergency.relationship, "Emergency contact relationship", 40);
  const emergencyPhone = normalizePhone(emergency.phone, "Emergency contact phone");
  const printedName = [firstName, middleInitial.toUpperCase(), lastName].filter(Boolean).join(" ");

  return {
    signedAt: now.toISOString(),
    signature: printedName,
    signaturePng,
    firstName,
    middleInitial: middleInitial.toUpperCase(),
    lastName,
    otherLastNames,
    address1,
    address2,
    city,
    state,
    zip,
    ssn,
    w9,
    i9,
    payMethod: deposit.payMethod,
    bankName,
    routingNumber,
    accountNumber,
    accountType: deposit.accountType,
    depositAck: deposit.depositAck,
    atWill: true,
    truthful: true,
    emergencyName,
    emergencyRelationship,
    emergencyPhone,
    trade,
  };
}

function readOptionalTrade(trade, tradeOther) {
  if (trade == null || trade === "") {
    if (tradeOther != null && tradeOther !== "" && typeof tradeOther !== "string") fail(400, "Trade is invalid.");
    return { position: "", positionOther: "", label: "" };
  }
  if (typeof trade !== "string") fail(400, "Trade is invalid.");
  return resolveTrade(trade, tradeOther);
}

function encryptOrNull(value) {
  return value ? encryptString(value) : null;
}

export function insertPacket(db, applicationId, packet) {
  db.prepare(
    `INSERT INTO new_hire_packets (
       id, application_id, employee_id, created_at, signed_at, signature_name, signature_png_ciphertext,
       first_name, middle_initial, last_name, other_last_names,
       address1, address2, postal_city, postal_state, postal_zip,
       ssn_ciphertext, dob_ciphertext,
       filing_status, w4_exempt, step2, step3_children, step3_other_dependents,
       step3_other_credits_cents, step3_total_cents, step4a_cents, step4b_cents, step4c_cents,
       citizenship, work_auth_until, i9_document,
       a_number_ciphertext, i94_ciphertext, passport_ciphertext, passport_country,
       preparer_used, preparer_first_name, preparer_last_name, preparer_address1, preparer_address2,
       preparer_city, preparer_state, preparer_zip, preparer_signature,
       bank_name, routing_ciphertext, account_ciphertext, account_type, deposit_ack, pay_method, packet_ack,
       ack_at_will, ack_handbook, ack_truthful, ack_version,
       emergency_name, emergency_relationship, emergency_phone, w4_revision, i9_revision,
       tax_form, w9_business_name, w9_tax_class, w9_certified
     ) VALUES (
       ?, ?, NULL, ?, ?, ?, ?,
       ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?,
       ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?, ?,
       ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?, ?
     )`,
  ).run(
    crypto.randomUUID(),
    applicationId,
    packet.signedAt,
    packet.signedAt,
    packet.signature,
    encryptString(packet.signaturePng),
    packet.firstName,
    packet.middleInitial,
    packet.lastName,
    packet.otherLastNames,
    packet.address1,
    packet.address2,
    packet.city,
    packet.state,
    packet.zip,
    packet.ssn ? encryptString(packet.ssn) : null,
    encryptString(packet.i9.dateOfBirth),
    "",
    0,
    "none",
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    packet.i9.citizenship,
    packet.i9.workAuthorizationUntil,
    packet.i9.document,
    encryptOrNull(packet.i9.aNumber),
    encryptOrNull(packet.i9.i94Number),
    encryptOrNull(packet.i9.passportNumber),
    packet.i9.passportCountry,
    packet.i9.preparer.used ? 1 : 0,
    packet.i9.preparer.firstName,
    packet.i9.preparer.lastName,
    packet.i9.preparer.address1,
    packet.i9.preparer.address2,
    packet.i9.preparer.city,
    packet.i9.preparer.state,
    packet.i9.preparer.zip,
    packet.i9.preparer.signature,
    packet.bankName,
    encryptOrNull(packet.routingNumber),
    encryptOrNull(packet.accountNumber),
    packet.accountType,
    packet.depositAck,
    packet.payMethod,
    1,
    1,
    0,
    1,
    ACK_VERSION,
    packet.emergencyName,
    packet.emergencyRelationship,
    packet.emergencyPhone,
    "",
    I9_REVISION,
    "w9",
    packet.w9.businessName,
    packet.w9.taxClass,
    packet.w9.certified ? 1 : 0,
  );
}

function copyPacketW9ToEmployee(db, applicationId, employeeId) {
  const row = db.prepare("SELECT * FROM new_hire_packets WHERE application_id = ?").get(applicationId);
  if (!row || row.tax_form !== "w9") return;
  const signaturePng = openSecret(row.signature_png_ciphertext);
  const tin = openSecret(row.ssn_ciphertext);
  savePacketContractorW9(db, employeeId, applicationId, {
    firstName: row.first_name,
    middleInitial: row.middle_initial,
    lastName: row.last_name,
    address1: row.address1,
    address2: row.address2,
    city: row.postal_city,
    state: row.postal_state,
    zip: row.postal_zip,
    ssn: tin,
    signaturePng,
    signedAt: row.signed_at,
    w9: {
      businessName: row.w9_business_name || "",
      taxClass: row.w9_tax_class || "individual",
      certified: row.w9_certified === 1,
    },
  });
}

function savePacketContractorW9(db, employeeId, applicationId, packet) {
  if (!employeeId) return;
  if (db.prepare("SELECT id FROM contractor_w9 WHERE employee_id = ?").get(employeeId)) return;
  const legalName = [packet.firstName, packet.middleInitial, packet.lastName].filter(Boolean).join(" ");
  const signedDate = chicagoDate(new Date(packet.signedAt));
  db.prepare(
    `INSERT INTO contractor_w9 (
       id, employee_id, application_id, legal_name, business_name, tax_class,
       address1, address2, city, state, postal_zip, tin_ciphertext, signature_png_ciphertext,
       certified, signed_at, signed_date
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID(),
    employeeId,
    applicationId,
    legalName,
    packet.w9.businessName,
    packet.w9.taxClass,
    packet.address1,
    packet.address2,
    packet.city,
    packet.state,
    packet.zip,
    packet.ssn ? encryptString(packet.ssn) : null,
    encryptString(packet.signaturePng),
    packet.w9.certified ? 1 : 0,
    packet.signedAt,
    signedDate,
  );
}

function uuidOk(id) {
  return typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id);
}

function loadPacket(db, applicationId) {
  if (!uuidOk(applicationId)) return null;
  return db.prepare(`${PACKET_SQL} WHERE p.application_id = ?`).get(applicationId) || null;
}

function logView(db, row, viewer, surface, extra, now) {
  recordAdminAudit(db, {
    actor: adminActor(viewer),
    action: extra?.field ? "new_hire.reveal" : "new_hire.view",
    targetType: "application",
    targetId: row.application_id,
    after: {
      name: row.full_name,
      where: surface,
      ...(extra?.field ? { field: extra.field } : {}),
    },
    now,
  });
}

function openSecret(payload) {
  return payload ? decryptString(payload) : "";
}

function maskedPacket(row) {
  const ssn = openSecret(row.ssn_ciphertext);
  const tinMasked = ssn ? maskSsn(ssn) : "";
  const routing = openSecret(row.routing_ciphertext);
  const account = openSecret(row.account_ciphertext);
  const aNumber = openSecret(row.a_number_ciphertext);
  const i94 = openSecret(row.i94_ciphertext);
  const passport = openSecret(row.passport_ciphertext);
  openSecret(row.dob_ciphertext);
  const legalName = [row.first_name, row.middle_initial, row.last_name].filter(Boolean).join(" ");
  return {
    applicationId: row.application_id,
    employeeId: row.employee_id,
    employeeName: row.employee_name || "",
    hired: Boolean(row.hired_at),
    signedAt: row.signed_at,
    signedCentral: centralStamp(new Date(row.signed_at)),
    signatureName: row.signature_name,
    signaturePng: openSecret(row.signature_png_ciphertext),
    legalName,
    otherLastNames: row.other_last_names,
    address: {
      line1: row.address1,
      line2: row.address2,
      city: row.postal_city,
      state: row.postal_state,
      zip: row.postal_zip,
    },
    phone: row.application_phone,
    email: row.application_email,
    taxForm: row.tax_form === "w9" ? "w9" : "w4",
    w4: row.tax_form === "w9"
      ? null
      : {
          revision: row.w4_revision,
          filingStatus: row.filing_status,
          exempt: row.w4_exempt === 1,
          step2: row.step2,
          qualifyingChildren: row.step3_children,
          otherDependents: row.step3_other_dependents,
          otherCreditsCents: row.step3_other_credits_cents,
          step3TotalCents: row.step3_total_cents,
          otherIncomeCents: row.step4a_cents,
          deductionsCents: row.step4b_cents,
          extraWithholdingCents: row.step4c_cents,
          ssnMasked: tinMasked,
        },
    w9: row.tax_form === "w9"
      ? {
          legalName,
          businessName: row.w9_business_name || "",
          taxClass: row.w9_tax_class || "",
          taxClassLabel: TAX_LABELS[row.w9_tax_class] || row.w9_tax_class || "",
          certified: row.w9_certified === 1,
          tinMasked,
          tinOnFile: Boolean(ssn),
        }
      : null,
    i9: {
      revision: row.i9_revision,
      section: 1,
      dateOfBirthMasked: MASKED_DATE,
      citizenship: row.citizenship,
      workAuthorizationUntil: row.work_auth_until,
      document: row.i9_document,
      aNumberMasked: aNumber ? maskTail(aNumber) : "",
      i94Masked: i94 ? maskTail(i94) : "",
      passportMasked: passport ? maskTail(passport) : "",
      passportCountry: row.passport_country,
      preparerUsed: row.preparer_used === 1,
      preparerName: [row.preparer_first_name, row.preparer_last_name].filter(Boolean).join(" "),
      preparerAddress: [row.preparer_address1, row.preparer_address2, row.preparer_city, row.preparer_state, row.preparer_zip]
        .filter(Boolean)
        .join(", "),
      preparerSignature: row.preparer_signature,
    },
    directDeposit: {
      payMethod: row.pay_method || "direct_deposit",
      bankName: row.bank_name,
      accountType: row.account_type,
      routingMasked: routing ? maskTail(routing) : "",
      accountMasked: account ? maskTail(account) : "",
      acknowledged: row.deposit_ack === 1,
    },
    acknowledgements: {
      version: row.ack_version,
      depositAuthorization: row.deposit_ack === 1,
      atWill: row.ack_at_will === 1,
      truthful: row.ack_truthful === 1,
    },
    emergency: {
      name: row.emergency_name,
      relationship: row.emergency_relationship,
      phone: row.emergency_phone,
    },
    section2Collected: false,
    texasStateWithholding: false,
    pendingApproval: row.employee_pending === 1,
    source: row.application_source || "applicant",
    trade: workerTradeFromApplication(row.application_position, row.application_position_other) || row.employee_trade || "",
    tradeChoice: splitTrade(
      workerTradeFromApplication(row.application_position, row.application_position_other) || row.employee_trade || "",
    ).trade,
    tradeOther: splitTrade(
      workerTradeFromApplication(row.application_position, row.application_position_other) || row.employee_trade || "",
    ).tradeOther,
    firstName: row.first_name,
    middleInitial: row.middle_initial,
    lastName: row.last_name,
    reviewed: Boolean(row.reviewed_at),
    reviewedAt: row.reviewed_at || "",
    reviewedBy: row.reviewed_by || "",
    reviewedCentral: row.reviewed_at ? centralStamp(new Date(row.reviewed_at)) : "",
  };
}

export function viewPacket(db, applicationId, viewer, surface = "Applicant record", now = new Date()) {
  const row = loadPacket(db, applicationId);
  if (!row) fail(404, "No new-hire packet was submitted.");
  logView(db, row, viewer, surface, null, now);
  return maskedPacket(row);
}

function presentRevealed(spec, plaintext) {
  if (spec.format === "ssn" || spec.format === "tin") return formatTin(plaintext);
  if (spec.format === "date") return plaintext;
  return plaintext;
}

export function revealField(db, applicationId, viewer, field, surface = "Applicant record", now = new Date()) {
  const spec = REVEAL_FIELDS[field];
  if (!spec) fail(400, "Choose a number to show.");
  const row = loadPacket(db, applicationId);
  if (!row) fail(404, "No new-hire packet was submitted.");
  if (!row[spec.column]) fail(404, "That number is not on this packet.");
  const plaintext = decryptString(row[spec.column]);
  if (!plaintext) fail(404, "That number is not on this packet.");
  logView(db, row, viewer, surface, { field: spec.label }, now);
  return {
    field,
    label: spec.label,
    value: presentRevealed(spec, plaintext),
  };
}

export function revealWorkerField(db, employeeId, viewer, field, now = new Date()) {
  if (!uuidOk(employeeId)) fail(404, "No new-hire packet was submitted.");
  const link = db.prepare("SELECT application_id FROM new_hire_packets WHERE employee_id = ?").get(employeeId);
  if (!link) fail(404, "No new-hire packet was submitted.");
  return revealField(db, link.application_id, viewer, field, "Worker record", now);
}

export function attachPacket(db, applicationId, viewer, employeeId, now = new Date()) {
  const row = loadPacket(db, applicationId);
  if (!row) fail(404, "No new-hire packet was submitted.");
  if (!uuidOk(employeeId)) fail(400, "Choose a worker.");
  const worker = db.prepare("SELECT id, display_name, role, active FROM employees WHERE id = ?").get(employeeId);
  if (!worker || worker.role !== "employee" || worker.active !== 1) fail(400, "Choose a worker.");
  const other = db
    .prepare("SELECT application_id FROM new_hire_packets WHERE employee_id = ? AND application_id != ?")
    .get(employeeId, row.application_id);
  if (other) fail(400, "That worker already has a new-hire packet.");
  if (row.employee_id !== employeeId) {
    db.prepare("UPDATE new_hire_packets SET employee_id = ? WHERE application_id = ?").run(employeeId, row.application_id);
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: "new_hire.attach",
      targetType: "application",
      targetId: row.application_id,
      before: { name: row.full_name, worker: row.employee_name || "" },
      after: { name: row.full_name, worker: worker.display_name },
      now,
    });
  }
  return { employeeId: worker.id, employeeName: worker.display_name };
}

const PAY_LABELS = {
  direct_deposit: "Direct deposit",
  check_mail: "Check by mail",
  check_pickup: "Check pickup at office",
};

function positionLabel(position, other) {
  return workerTradeFromApplication(position, other);
}

function optionalId(value, label) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !uuidOk(value)) fail(400, `${label} is invalid.`);
  return value;
}

function hireBody(body) {
  const input = body == null ? {} : body;
  if (!input || typeof input !== "object" || Array.isArray(input)) fail(400, "Invalid request.");
  assertFields(input, ["companyId", "projectId"]);
  return {
    companyId: optionalId(input.companyId, "Company"),
    projectId: optionalId(input.projectId, "Job site"),
  };
}

function placementCompany(db, companyId) {
  if (!companyId) return null;
  const company = db
    .prepare("SELECT id, name, address, city, active, archived FROM companies WHERE id = ?")
    .get(companyId);
  if (!company || company.active !== 1 || company.archived === 1) fail(400, "Choose an active company.");
  return company;
}

function placementSite(db, projectId, company) {
  if (!projectId) return null;
  if (!company) fail(400, "Choose a company before a job site.");
  const project = db
    .prepare("SELECT id, name, active, company_id FROM projects WHERE id = ?")
    .get(projectId);
  if (!project || project.active !== 1 || project.company_id !== company.id) {
    fail(400, "Choose a job site for that company.");
  }
  return project;
}

function siteLabelFor(project, company) {
  if (!project) return null;
  return mailboxJobLabel({
    name: project.name,
    companyName: company?.name || "",
    companyAddress: company?.address || "",
    companyCity: company?.city || "",
  });
}

export function hirePlacements(db) {
  const companies = db
    .prepare(
      `SELECT id, name, address, city
       FROM companies
       WHERE active = 1 AND archived = 0
       ORDER BY name COLLATE NOCASE`,
    )
    .all();
  const sites = db
    .prepare(
      `SELECT id, name, company_id
       FROM projects
       WHERE active = 1 AND company_id IS NOT NULL
       ORDER BY name COLLATE NOCASE`,
    )
    .all();
  return {
    companies: companies.map((company) => ({
      id: company.id,
      name: company.name,
      sites: sites
        .filter((site) => site.company_id === company.id)
        .map((site) => ({
          id: site.id,
          label: siteLabelFor(site, company),
        })),
    })),
  };
}

function alreadyHired(row) {
  return Boolean(row?.hired_at || row?.employee_id);
}

function approvalBlocked(db, application, packet) {
  if (application?.hired_at) return true;
  if (!packet?.employee_id) return false;
  const worker = db.prepare("SELECT pending_approval FROM employees WHERE id = ?").get(packet.employee_id);
  return Number(worker?.pending_approval) !== 1;
}

function squash(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function stageExistingContact(db, application, body) {
  const emergency = body?.emergency && typeof body.emergency === "object" ? body.emergency : {};
  db.prepare(
    `UPDATE applications SET
       address1 = ?, address2 = ?, city = ?, state = ?, postal_zip = ?,
       emergency_name = ?, emergency_relationship = ?, emergency_phone = ?
     WHERE id = ?`,
  ).run(
    squash(body?.address1),
    squash(body?.address2),
    squash(body?.city),
    squash(body?.state).toUpperCase(),
    squash(body?.zip),
    squash(emergency.name),
    squash(emergency.relationship),
    squash(emergency.phone),
    application.id,
  );
  return db.prepare("SELECT * FROM applications WHERE id = ?").get(application.id);
}

/**
 * Creates one active worker from a completed packet and links that packet.
 * The Social Security number stays on the packet. Trade, phone, email, and
 * pay method stay on the application and packet, which this link keeps.
 * Company and job site use the worker's company and assigned project.
 */
async function approvePendingEmployee(db, application, packet, pending, viewer, company, project, now) {
  const legalName = [packet.first_name, packet.middle_initial, packet.last_name].filter(Boolean).join(" ");
  const name = legalName || pending.display_name;
  const hiredAt = now.toISOString();
  const trade = positionLabel(application.position, application.position_other) || pending.trade || "";
  const payMethod = packet.pay_method || "direct_deposit";
  const phone = application.phone || "";
  const write = db.transaction(() => {
    const freshApplication = db.prepare("SELECT hired_at FROM applications WHERE id = ?").get(application.id);
    const freshPacket = db.prepare("SELECT employee_id FROM new_hire_packets WHERE application_id = ?").get(application.id);
    const freshWorker = db
      .prepare("SELECT id, pending_approval, active FROM employees WHERE id = ?")
      .get(pending.id);
    if (!freshPacket || !freshWorker || Number(freshWorker.pending_approval) !== 1 || freshApplication?.hired_at) {
      fail(409, "This applicant is already on the roster.");
    }
    const freshCompany = placementCompany(db, company?.id || null);
    const freshProject = placementSite(db, project?.id || null, freshCompany);
    const activated = db
      .prepare(
        `UPDATE employees SET
           active = 1,
           pending_approval = 0,
           company_id = ?,
           display_name = ?,
           first_name = ?,
           last_name = ?,
           hired_at = ?,
           trade = ?
         WHERE id = ? AND pending_approval = 1 AND role = 'employee'`,
      )
      .run(
        freshCompany?.id || null,
        name,
        packet.first_name,
        packet.last_name,
        hiredAt,
        trade,
        pending.id,
      );
    if (activated.changes !== 1) fail(409, "This applicant is already on the roster.");
    db.prepare("UPDATE new_hire_packets SET employee_id = ? WHERE application_id = ?").run(pending.id, application.id);
    copyPacketW9ToEmployee(db, application.id, pending.id);
    const marked = db
      .prepare("UPDATE applications SET hired_at = ?, hired_employee_id = ?, full_name = ? WHERE id = ? AND hired_at IS NULL")
      .run(hiredAt, pending.id, name, application.id);
    if (marked.changes !== 1) fail(409, "This applicant is already on the roster.");
    closeSignupNotices(db, pending.id, viewer?.name || viewer?.username || "admin", now);
    if (freshProject) {
      setWorkerAssignment(
        db,
        pending.id,
        { projectId: freshProject.id, foreman: "", inHouseForeman: false },
        adminActor(viewer),
      );
    }
    const label = siteLabelFor(freshProject, freshCompany);
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: "applicant.hire",
      targetType: "application",
      targetId: application.id,
      before: { name: application.full_name, hired: false },
      after: {
        name,
        username: pending.username,
        workerId: pending.id,
        keptLogin: true,
        trade,
        phone,
        email: application.email,
        payMethod,
        companyName: freshCompany?.name || null,
        projectName: label,
      },
      now,
    });
    return {
      hired: true,
      worker: {
        id: pending.id,
        name,
        username: pending.username,
        keptLogin: true,
        companyId: freshCompany?.id || null,
        companyName: freshCompany?.name || null,
        projectId: freshProject?.id || null,
        siteLabel: label,
        trade,
        phone,
        email: application.email,
        payMethod,
        payMethodLabel: PAY_LABELS[payMethod] || payMethod,
      },
    };
  });
  try {
    return write.immediate();
  } catch (error) {
    if (error?.status) throw error;
    if (String(error?.code || "").startsWith("SQLITE_CONSTRAINT")) {
      fail(409, "This applicant is already on the roster.");
    }
    throw error;
  }
}

export async function approveApplicant(db, applicationId, viewer, body, now = new Date()) {
  if (!uuidOk(applicationId)) fail(404, "Applicant not found.");
  const choice = hireBody(body);
  const application = db.prepare("SELECT * FROM applications WHERE id = ?").get(applicationId);
  if (!application) fail(404, "Applicant not found.");
  const packet = db.prepare("SELECT * FROM new_hire_packets WHERE application_id = ?").get(application.id);
  if (!packet) fail(404, "No new-hire packet was submitted.");
  if (approvalBlocked(db, application, packet)) {
    fail(409, "This applicant is already on the roster.");
  }
  const pending = application.pending_employee_id
    ? db.prepare("SELECT * FROM employees WHERE id = ?").get(application.pending_employee_id)
    : null;
  if (pending && Number(pending.pending_approval) === 1 && pending.role === "employee") {
    const company = placementCompany(db, choice.companyId);
    const project = placementSite(db, choice.projectId, company);
    return approvePendingEmployee(db, application, packet, pending, viewer, company, project, now);
  }
  const company = placementCompany(db, choice.companyId);
  const project = placementSite(db, choice.projectId, company);
  const legalName = [packet.first_name, packet.middle_initial, packet.last_name].filter(Boolean).join(" ");
  const name = legalName || application.full_name;
  const username = nextEmployeeUsername(db, `${packet.first_name || ""} ${packet.last_name || ""}`.trim() || name);
  const pin = randomPin();
  let prepared;
  try {
    prepared = await prepareNewEmployee(db, {
      username,
      name,
      pin,
      role: "employee",
      actor: adminActor(viewer),
      companyId: company ? company.id : null,
      active: true,
    });
  } catch (error) {
    if (error?.status) throw error;
    fail(400, error.message);
  }
  const hiredAt = now.toISOString();
  const trade = positionLabel(application.position, application.position_other);
  const payMethod = packet.pay_method || "direct_deposit";
  const write = db.transaction(() => {
    const freshApplication = db.prepare("SELECT hired_at FROM applications WHERE id = ?").get(application.id);
    const freshPacket = db
      .prepare("SELECT employee_id, ssn_ciphertext FROM new_hire_packets WHERE application_id = ?")
      .get(application.id);
    if (!freshPacket) fail(404, "No new-hire packet was submitted.");
    if (approvalBlocked(db, { hired_at: freshApplication?.hired_at }, freshPacket)) {
      fail(409, "This applicant is already on the roster.");
    }
    const freshCompany = placementCompany(db, company?.id || null);
    const freshProject = placementSite(db, project?.id || null, freshCompany);
    commitNewEmployee(db, prepared);
    db.prepare("UPDATE employees SET trade = ? WHERE id = ?").run(trade, prepared.id);
    const linked = db
      .prepare(
        "UPDATE new_hire_packets SET employee_id = ? WHERE application_id = ? AND employee_id IS NULL",
      )
      .run(prepared.id, application.id);
    if (linked.changes !== 1) fail(409, "This applicant is already on the roster.");
    copyPacketW9ToEmployee(db, application.id, prepared.id);
    const marked = db
      .prepare(
        "UPDATE applications SET hired_at = ?, hired_employee_id = ? WHERE id = ? AND hired_at IS NULL",
      )
      .run(hiredAt, prepared.id, application.id);
    if (marked.changes !== 1) fail(409, "This applicant is already on the roster.");
    if (freshProject) {
      setWorkerAssignment(
        db,
        prepared.id,
        { projectId: freshProject.id, foreman: "", inHouseForeman: false },
        adminActor(viewer),
      );
    }
    const label = siteLabelFor(freshProject, freshCompany);
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: "applicant.hire",
      targetType: "application",
      targetId: application.id,
      before: { name: application.full_name, hired: false },
      after: {
        name: prepared.name,
        username: prepared.username,
        workerId: prepared.id,
        trade,
        phone: application.phone,
        email: application.email,
        payMethod,
        companyName: freshCompany?.name || null,
        projectName: label,
      },
      now,
    });
    return {
      hired: true,
      worker: {
        id: prepared.id,
        name: prepared.name,
        username: prepared.username,
        pin,
        companyId: freshCompany?.id || null,
        companyName: freshCompany?.name || null,
        projectId: freshProject?.id || null,
        siteLabel: label,
        trade,
        phone: application.phone,
        email: application.email,
        payMethod,
        payMethodLabel: PAY_LABELS[payMethod] || payMethod,
      },
    };
  });
  try {
    return write.immediate();
  } catch (error) {
    if (error?.status) throw error;
    if (String(error?.code || "").startsWith("SQLITE_CONSTRAINT")) {
      fail(409, "This applicant is already on the roster.");
    }
    throw error;
  }
}

export function listWorkers(db) {
  const rows = db
    .prepare(
      `SELECT e.id, e.display_name AS name, e.username,
              CASE WHEN p.id IS NULL THEN 0 ELSE 1 END AS has_packet
       FROM employees e
       LEFT JOIN new_hire_packets p ON p.employee_id = e.id
       WHERE e.role = 'employee' AND e.active = 1
       ORDER BY e.display_name COLLATE NOCASE, e.id`,
    )
    .all();
  return {
    workers: rows.map((row) => ({
      id: row.id,
      name: row.name,
      username: row.username,
      hasPacket: row.has_packet === 1,
    })),
  };
}

export function viewWorker(db, employeeId, viewer, now = new Date()) {
  if (!uuidOk(employeeId)) fail(404, "Worker not found.");
  const worker = db
    .prepare("SELECT id, display_name AS name, username, role, trade FROM employees WHERE id = ?")
    .get(employeeId);
  if (!worker || worker.role !== "employee") fail(404, "Worker not found.");
  const row = db.prepare(`${PACKET_SQL} WHERE p.employee_id = ?`).get(employeeId);
  return {
    worker: { id: worker.id, name: worker.name, username: worker.username, trade: worker.trade || "" },
    packet: row ? viewPacket(db, row.application_id, viewer, "Worker record", now) : null,
  };
}

export function applicationHasPacket(db, applicationId) {
  const row = db.prepare("SELECT 1 AS ok FROM new_hire_packets WHERE application_id = ?").get(applicationId);
  return Boolean(row);
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function tokenShapeOk(token) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(token);
}

function loadApplication(db, applicationId) {
  if (!uuidOk(applicationId)) return null;
  return db.prepare("SELECT * FROM applications WHERE id = ?").get(applicationId) || null;
}

function findLink(db, token, now) {
  if (!tokenShapeOk(token)) fail(404, "This link is not valid.");
  const link = db.prepare("SELECT * FROM new_hire_links WHERE token_hash = ?").get(hashToken(token));
  if (!link || link.superseded_at) fail(404, "This link is not valid.");
  if (link.used_at) fail(410, "This packet was already sent.");
  if (link.expires_at <= now.toISOString()) fail(410, "This link has expired. Ask the office for a new one.");
  return link;
}

export function sendHireLink(db, applicationId, viewer, origin, now = new Date()) {
  const application = loadApplication(db, applicationId);
  if (!application) fail(404, "Applicant not found.");
  if (applicationHasPacket(db, application.id)) fail(400, "This person already sent the new-hire packet.");
  if (typeof origin !== "string" || !/^https?:\/\/[^/]+$/.test(origin)) fail(400, "The office cannot build that link.");
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + HIRE_LINK_MS).toISOString();
  const save = db.transaction(() => {
    db.prepare(
      `UPDATE new_hire_links
       SET superseded_at = ?
       WHERE application_id = ? AND used_at IS NULL AND superseded_at IS NULL`,
    ).run(now.toISOString(), application.id);
    db.prepare(
      `INSERT INTO new_hire_links (
         id, application_id, token_hash, created_at, expires_at, used_at, superseded_at, created_by
       ) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
    ).run(crypto.randomUUID(), application.id, hashToken(token), now.toISOString(), expiresAt, adminActor(viewer).slice(0, 200));
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: "new_hire.send",
      targetType: "application",
      targetId: application.id,
      after: { name: application.full_name, expires: centralStamp(new Date(expiresAt)) },
      now,
    });
  });
  save();
  return {
    url: `${origin}/hire/${token}`,
    expiresAt,
    expiresCentral: centralStamp(new Date(expiresAt)),
  };
}

function hirePrefill(application, link) {
  return {
    fullName: application.full_name,
    phone: application.phone,
    email: application.email,
    address1: application.address1,
    address2: application.address2,
    city: application.city,
    state: application.state,
    zip: application.postal_zip,
    expiresAt: link.expires_at,
    expiresCentral: centralStamp(new Date(link.expires_at)),
    trade: workerTradeFromApplication(application.position, application.position_other),
    tradeChoice: splitTrade(workerTradeFromApplication(application.position, application.position_other)).trade
      || application.position
      || "",
    tradeOther: application.position === "Other" ? application.position_other || "" : splitTrade(application.position_other).tradeOther,
  };
}

export function openHireLink(db, token, now = new Date()) {
  const link = findLink(db, token, now);
  const application = loadApplication(db, link.application_id);
  if (!application || applicationHasPacket(db, application.id)) fail(410, "This packet was already sent.");
  const pending = application.pending_employee_id
    ? db.prepare("SELECT first_name, last_name FROM employees WHERE id = ?").get(application.pending_employee_id)
    : null;
  return {
    ...hirePrefill(application, link),
    needsContact: application.source === "existing",
    firstName: pending?.first_name || "",
    lastName: pending?.last_name || "",
  };
}

export function submitHireLink(db, token, body, now = new Date()) {
  const link = findLink(db, token, now);
  const application = loadApplication(db, link.application_id);
  if (!application) fail(404, "This link is not valid.");
  if (applicationHasPacket(db, application.id)) fail(410, "This packet was already sent.");
  const incoming = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  let saved;
  const persist = db.transaction(() => {
    const current = db.prepare("SELECT used_at, superseded_at, expires_at FROM new_hire_links WHERE id = ?").get(link.id);
    if (!current || current.used_at || current.superseded_at || current.expires_at <= now.toISOString()) {
      fail(410, "This packet was already sent.");
    }
    if (applicationHasPacket(db, application.id)) fail(410, "This packet was already sent.");
    const working = application.source === "existing" ? stageExistingContact(db, application, incoming) : application;
    const packetInput = {
      ...incoming,
      address1: working.address1,
      address2: working.address2 || "",
      city: working.city,
      state: working.state,
      zip: working.postal_zip,
      emergency: {
        name: working.emergency_name,
        relationship: working.emergency_relationship,
        phone: working.emergency_phone,
      },
    };
    const packet = readPacket(
      packetInput,
      { fullName: working.full_name, city: working.city, state: working.state },
      now,
    );
    if (Object.hasOwn(incoming, "trade") || Object.hasOwn(incoming, "tradeOther")) {
      db.prepare("UPDATE applications SET position = ?, position_other = ? WHERE id = ?").run(
        packet.trade.position,
        packet.trade.positionOther,
        working.id,
      );
      working.position = packet.trade.position;
      working.position_other = packet.trade.positionOther;
    }
    insertPacket(db, working.id, packet);
    if (working.pending_employee_id) savePacketContractorW9(db, working.pending_employee_id, working.id, packet);
    const legalName = [packet.firstName, packet.middleInitial, packet.lastName].filter(Boolean).join(" ");
    db.prepare(
      `UPDATE applications SET
         full_name = ?, address1 = ?, address2 = ?, city = ?, state = ?, postal_zip = ?,
         emergency_name = ?, emergency_relationship = ?, emergency_phone = ?
       WHERE id = ?`,
    ).run(
      legalName || working.full_name,
      packet.address1,
      packet.address2,
      packet.city,
      packet.state,
      packet.zip,
      packet.emergencyName,
      packet.emergencyRelationship,
      packet.emergencyPhone,
      working.id,
    );
    if (working.pending_employee_id) {
      db.prepare(
        `UPDATE employees SET first_name = ?, last_name = ?, display_name = ?, trade = ?
         WHERE id = ? AND pending_approval = 1`,
      ).run(
        packet.firstName,
        packet.lastName,
        legalName || packet.firstName,
        packet.trade.label || workerTradeFromApplication(working.position, working.position_other),
        working.pending_employee_id,
      );
      db.prepare("UPDATE new_hire_packets SET employee_id = ? WHERE application_id = ? AND employee_id IS NULL").run(
        working.pending_employee_id,
        working.id,
      );
      const worker = db
        .prepare("SELECT display_name, username FROM employees WHERE id = ?")
        .get(working.pending_employee_id);
      if (worker) {
        addSignupNotice(db, {
          name: worker.display_name,
          phone: working.phone || "",
          username: worker.username,
          employeeId: working.pending_employee_id,
          applicationId: working.id,
          createdAt: now.toISOString(),
        });
        addSignupNotice(db, {
          name: legalName || worker.display_name,
          phone: working.phone || "",
          username: worker.username,
          employeeId: working.pending_employee_id,
          applicationId: working.id,
          createdAt: now.toISOString(),
          stage: "w9",
        });
      }
    }
    db.prepare("UPDATE new_hire_links SET used_at = ? WHERE id = ?").run(now.toISOString(), link.id);
    return { ...packet, existingEmployee: working.source === "existing" };
  });
  try {
    saved = persist();
  } catch (error) {
    if (error?.status === 503) {
      const wrapped = new Error("We cannot accept this paperwork right now. Please call the office.");
      wrapped.status = 503;
      throw wrapped;
    }
    throw error;
  }
  return {
    ok: true,
    signedAt: saved.signedAt,
    signedCentral: centralStamp(now),
    existingEmployee: Boolean(saved.existingEmployee),
    w9Complete: Boolean(saved.existingEmployee),
    w9: saved.existingEmployee
      ? {
          legalName: [saved.firstName, saved.middleInitial, saved.lastName].filter(Boolean).join(" "),
          address1: saved.address1,
          address2: saved.address2 || "",
          city: saved.city,
          state: saved.state,
          zip: saved.zip,
        }
      : undefined,
    message: saved.existingEmployee
      ? "Waiting for office approval."
      : "Thanks. We received your new-hire packet. You can close this page.",
  };
}

const REVIEW_FIELDS = [
  "firstName",
  "middleInitial",
  "lastName",
  "otherLastNames",
  "address1",
  "address2",
  "city",
  "state",
  "zip",
  "phone",
  "email",
  "trade",
  "tradeOther",
  "businessName",
  "taxClass",
  "emergencyName",
  "emergencyRelationship",
  "emergencyPhone",
  "markDone",
];

export function savePacketReview(db, applicationId, viewer, body, now = new Date()) {
  const row = loadPacket(db, applicationId);
  if (!row) fail(404, "No new-hire packet was submitted.");
  const input = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  assertFields(input, REVIEW_FIELDS);
  const firstName = personName(input.firstName ?? row.first_name, "First name", 40);
  const middleInitial = optionalBlank(input.middleInitial ?? row.middle_initial, "Middle initial", 1, /^[A-Za-z]$/);
  const lastName = personName(input.lastName ?? row.last_name, "Last name", 40);
  const otherLastNames = personName(input.otherLastNames ?? row.other_last_names, "Other last names", 80, { required: false });
  const address1 = cleanText(input.address1 ?? row.address1, "Street address", 80);
  const address2 = optionalBlank(input.address2 ?? row.address2, "Apartment", 40);
  const city = personName(input.city ?? row.postal_city, "City", 60);
  const state = readState(input.state ?? row.postal_state, "the mailing address");
  const zip = readZip(input.zip ?? row.postal_zip, "ZIP code");
  const phone = typeof input.phone === "string" && input.phone.trim()
    ? normalizePhone(input.phone, "Phone")
    : (input.phone == null || input.phone === "" ? "" : fail(400, "Phone is invalid."));
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : (row.application_email || "");
  if (email && (email.length > 120 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))) {
    fail(400, "Enter a valid email address.");
  }
  const trade = Object.hasOwn(input, "trade") || Object.hasOwn(input, "tradeOther")
    ? readOptionalTrade(input.trade, input.tradeOther)
    : {
        position: row.application_position || "",
        positionOther: row.application_position_other || "",
        label: workerTradeFromApplication(row.application_position, row.application_position_other),
      };
  const businessName = cleanText(input.businessName ?? row.w9_business_name ?? "", "Business name", 80, { required: false });
  const taxClass = typeof input.taxClass === "string" && input.taxClass
    ? input.taxClass
    : (row.w9_tax_class || "");
  if (taxClass && !TAX_CLASSES.has(taxClass)) fail(400, "Choose a tax classification.");
  const emergencyName = personName(input.emergencyName ?? row.emergency_name, "Emergency contact name", 80);
  const emergencyRelationship = cleanText(input.emergencyRelationship ?? row.emergency_relationship, "Emergency contact relationship", 40);
  const emergencyPhone = normalizePhone(input.emergencyPhone ?? row.emergency_phone, "Emergency contact phone");
  const markDone = input.markDone !== false;
  const reviewedAt = markDone ? now.toISOString() : row.reviewed_at;
  const reviewedBy = markDone ? adminActor(viewer).slice(0, 200) : (row.reviewed_by || "");
  const legalName = [firstName, middleInitial.toUpperCase(), lastName].filter(Boolean).join(" ");

  db.transaction(() => {
    db.prepare(
      `UPDATE new_hire_packets SET
         first_name = ?, middle_initial = ?, last_name = ?, other_last_names = ?,
         address1 = ?, address2 = ?, postal_city = ?, postal_state = ?, postal_zip = ?,
         emergency_name = ?, emergency_relationship = ?, emergency_phone = ?,
         w9_business_name = ?, w9_tax_class = ?,
         reviewed_at = ?, reviewed_by = ?
       WHERE application_id = ?`,
    ).run(
      firstName,
      middleInitial.toUpperCase(),
      lastName,
      otherLastNames,
      address1,
      address2,
      city,
      state,
      zip,
      emergencyName,
      emergencyRelationship,
      emergencyPhone,
      businessName,
      taxClass,
      reviewedAt,
      reviewedBy,
      applicationId,
    );
    db.prepare(
      `UPDATE applications SET
         full_name = ?, phone = ?, email = ?, address1 = ?, address2 = ?, city = ?, state = ?, postal_zip = ?,
         emergency_name = ?, emergency_relationship = ?, emergency_phone = ?,
         position = ?, position_other = ?
       WHERE id = ?`,
    ).run(
      legalName,
      phone,
      email,
      address1,
      address2,
      city,
      state,
      zip,
      emergencyName,
      emergencyRelationship,
      emergencyPhone,
      trade.position,
      trade.positionOther,
      applicationId,
    );
    const employeeId = row.employee_id
      || db.prepare("SELECT pending_employee_id FROM applications WHERE id = ?").get(applicationId)?.pending_employee_id;
    if (employeeId) {
      db.prepare(
        `UPDATE employees SET
           display_name = ?, first_name = ?, last_name = ?, phone = ?, email = ?,
           address1 = ?, address2 = ?, city = ?, state = ?, postal_zip = ?, trade = ?,
           emergency_name = ?, emergency_relationship = ?, emergency_phone = ?
         WHERE id = ?`,
      ).run(
        legalName,
        firstName,
        lastName,
        phone,
        email,
        address1,
        address2,
        city,
        state,
        zip,
        trade.label,
        emergencyName,
        emergencyRelationship,
        emergencyPhone,
        employeeId,
      );
    }
    recordAdminAudit(db, {
      actor: adminActor(viewer),
      action: markDone ? "new_hire.review" : "new_hire.edit",
      targetType: "application",
      targetId: applicationId,
      after: { name: legalName, reviewed: Boolean(reviewedAt), trade: trade.label },
      now,
    });
  })();
  return viewPacket(db, applicationId, viewer, "Applicant record", now);
}

export function saveWorkerPacketReview(db, employeeId, viewer, body, now = new Date()) {
  if (!uuidOk(employeeId)) fail(404, "No new-hire packet was submitted.");
  const link = db.prepare("SELECT application_id FROM new_hire_packets WHERE employee_id = ?").get(employeeId);
  if (!link) fail(404, "No new-hire packet was submitted.");
  return savePacketReview(db, link.application_id, viewer, body, now);
}
