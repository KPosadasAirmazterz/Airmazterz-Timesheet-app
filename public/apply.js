import { draftId, readDraft, writeDraft } from "./existing-draft.js";
import { applyStatic, onLanguageChange, t, translateError } from "./packet-i18n.js";
import { newPinError } from "./shared/pin.js";
import { applyTradeValue, bindTradeOther, fillTradeSelect } from "./shared/trades.js";

const STEPS = ["welcome", "position", "questions", "application", "emergency"];

const STATES = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"],
  ["CA", "California"], ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"],
  ["DC", "District of Columbia"], ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"],
  ["ID", "Idaho"], ["IL", "Illinois"], ["IN", "Indiana"], ["IA", "Iowa"],
  ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"],
  ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
  ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"],
  ["NV", "Nevada"], ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"],
  ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"],
  ["OK", "Oklahoma"], ["OR", "Oregon"], ["PA", "Pennsylvania"], ["RI", "Rhode Island"],
  ["SC", "South Carolina"], ["SD", "South Dakota"], ["TN", "Tennessee"], ["TX", "Texas"],
  ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"], ["WA", "Washington"],
  ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
];

const form = document.querySelector("#apply-form");
const formError = document.querySelector("#form-error");
const stepLabel = document.querySelector("#step-label");
const thanks = document.querySelector("#step-thanks");
const positionSelect = document.querySelector("#position");
const otherWrap = document.querySelector("#other-wrap");
const employers = document.querySelector("#employers");
const references = document.querySelector("#references");
const addEmployer = document.querySelector("#add-employer");
const addReference = document.querySelector("#add-reference");
const submitButton = document.querySelector("#submit-application");

let stepIndex = 0;
let sending = false;
let errorKey = "";

function setError(message) {
  errorKey = message || "";
  formError.hidden = !errorKey;
  formError.textContent = errorKey ? translateError(errorKey) : "";
  if (errorKey) formError.scrollIntoView({ block: "nearest" });
}

function checked(name) {
  const input = form.querySelector(`input[name="${name}"]:checked`);
  return input ? input.value : "";
}

function valueOf(id) {
  return document.querySelector(id).value.trim();
}

function paintStep(index, { scroll = false } = {}) {
  stepIndex = index;
  for (const name of STEPS) {
    document.querySelector(`#step-${name}`).hidden = name !== STEPS[index];
  }
  stepLabel.hidden = false;
  stepLabel.textContent = t("Step {current} of {total}", { current: index + 1, total: STEPS.length });
  if (scroll) window.scrollTo(0, 0);
}

function showStep(index) {
  setError("");
  paintStep(index, { scroll: true });
}

function digits(value) {
  const raw = String(value || "").replace(/\D/g, "");
  if (raw.length === 11 && raw.startsWith("1")) return raw.slice(1);
  return raw;
}

function phoneOk(value) {
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits(value));
}

function readCards(root) {
  return [...root.querySelectorAll(".repeat-card")].map((card) => {
    const values = {};
    for (const field of card.querySelectorAll("input, textarea")) values[field.name] = field.value.trim();
    return values;
  });
}

function renumber(root, labelKey) {
  [...root.querySelectorAll(".repeat-card")].forEach((card, index) => {
    card.querySelector("h3").textContent = t(labelKey, { n: index + 1 });
  });
}

function addCard(root, templateId, labelKey) {
  const node = document.querySelector(templateId).content.firstElementChild.cloneNode(true);
  root.append(node);
  applyStatic(node);
  renumber(root, labelKey);
}

function refreshEmployers() {
  addEmployer.hidden = employers.children.length >= 3;
}

function referenceEmpty(row) {
  return !row.name && !row.phone && !row.relationship && !row.company;
}

function refreshReferences() {
  addReference.hidden = references.children.length >= 3;
}

function legalName() {
  return [valueOf("#first-name"), valueOf("#middle-initial"), valueOf("#last-name")].filter(Boolean).join(" ");
}

function validatePosition() {
  if (!positionSelect.value) return "Choose a position.";
  if (positionSelect.value === "Other" && !valueOf("#position-other")) return "Tell us the other work.";
  return "";
}

function validateQuestions() {
  const years = document.querySelector("#years").value;
  if (years === "" || !Number.isInteger(Number(years)) || Number(years) < 0 || Number(years) > 60) {
    return "Enter years of experience as a whole number from 0 to 60.";
  }
  if (!checked("ownTools")) return "Say whether you have your own tools.";
  if (!checked("driversLicense")) return "Say whether you have a valid driver's license and reliable transportation.";
  if (!checked("willingToTravel")) return "Say whether you are willing to travel.";
  if (!checked("preferredLanguage")) return "Choose English or Spanish.";
  return "";
}

function validateApplication() {
  if (!valueOf("#first-name")) return "First name is required.";
  if (valueOf("#middle-initial") && !/^[A-Za-z]$/.test(valueOf("#middle-initial"))) return "Middle initial is invalid.";
  if (!valueOf("#last-name")) return "Last name is required.";
  if (!phoneOk(valueOf("#phone"))) return "Phone must be a 10-digit US phone number.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(valueOf("#email"))) return "Enter a valid email address.";
  if (!valueOf("#address1")) return "Street address is required.";
  if (!valueOf("#city")) return "City is required.";
  if (!valueOf("#state")) return "Choose a state.";
  if (!/^\d{5}(-\d{4})?$/.test(valueOf("#zip"))) return "ZIP code must be a 5-digit ZIP code.";
  if (!document.querySelector("#availability").value) return "Choose the date you can start.";
  for (const [index, row] of readCards(employers).entries()) {
    if (!row.company || !row.role || !row.dates || !row.duties) {
      return `Finish every field for employer ${index + 1}, or remove that employer.`;
    }
  }
  for (const [index, row] of readCards(references).entries()) {
    if (referenceEmpty(row)) continue;
    if (!row.name || !row.phone || !row.relationship || !row.company) {
      return `Finish reference ${index + 1}, or clear it.`;
    }
    if (!phoneOk(row.phone)) return `Enter a 10-digit phone number for reference ${index + 1}.`;
  }
  if (!document.querySelector("#consent").checked) return "Confirm that the information is accurate.";
  return "";
}

function validateEmergency() {
  if (!valueOf("#emergency-name")) return "Emergency contact name is required.";
  if (!valueOf("#emergency-relationship")) return "Emergency contact relationship is required.";
  if (!phoneOk(valueOf("#emergency-phone"))) return "Emergency contact phone must be a 10-digit US phone number.";
  return "";
}

const validators = {
  welcome: () => "",
  position: validatePosition,
  questions: validateQuestions,
  application: validateApplication,
  emergency: () => "",
};

function payload() {
  const position = positionSelect.value;
  const body = {
    position,
    yearsExperience: Number(document.querySelector("#years").value),
    ownTools: checked("ownTools"),
    driversLicense: checked("driversLicense"),
    certifications: document.querySelector("#certifications").value.trim(),
    willingToTravel: checked("willingToTravel"),
    preferredLanguage: checked("preferredLanguage"),
    fullName: legalName(),
    phone: valueOf("#phone"),
    email: valueOf("#email"),
    address1: valueOf("#address1"),
    address2: valueOf("#address2"),
    city: valueOf("#city"),
    state: valueOf("#state"),
    zip: valueOf("#zip"),
    availabilityStart: document.querySelector("#availability").value,
    workHistory: readCards(employers),
    references: readCards(references).filter((row) => !referenceEmpty(row)),
    emergency: {
      name: valueOf("#emergency-name"),
      relationship: valueOf("#emergency-relationship"),
      phone: valueOf("#emergency-phone"),
    },
    consent: document.querySelector("#consent").checked === true,
  };
  if (position === "Other") body.positionOther = valueOf("#position-other");
  return body;
}

function advance() {
  const message = validators[STEPS[stepIndex]]();
  if (message) {
    setError(message);
    return;
  }
  showStep(stepIndex + 1);
}

function renderThanks() {
  const name = valueOf("#first-name") || t("there");
  document.querySelector("#thanks-copy").textContent = t(
    "Thanks, {name}. We received your application. Someone from Airmazterz may get in touch if there is a fit. This does not mean a job is waiting, and it does not set your pay or your hours. Tax forms come later, after a job offer. You can close this page.",
    { name },
  );
}

async function submitApplication() {
  if (sending) return;
  const earlier = validateApplication();
  if (earlier) {
    setError(earlier);
    return;
  }
  const message = validateEmergency();
  if (message) {
    setError(message);
    return;
  }
  sending = true;
  submitButton.disabled = true;
  submitButton.textContent = t("Sending…");
  setError("");
  try {
    const response = await fetch("/api/apply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload()),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not send the application.");
    renderThanks();
    form.hidden = true;
    stepLabel.hidden = true;
    thanks.hidden = false;
    window.scrollTo(0, 0);
  } catch (error) {
    setError(error.message || "Could not send the application.");
    sending = false;
    submitButton.disabled = false;
    submitButton.textContent = t("Submit application");
  }
}

function fillStates(select) {
  for (const [code, name] of STATES) {
    const option = document.createElement("option");
    option.value = code;
    option.textContent = name;
    select.append(option);
  }
}

function bindRepeats(root, labelKey, refresh) {
  root.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove]");
    if (!button || !root.contains(button)) return;
    button.closest(".repeat-card").remove();
    renumber(root, labelKey);
    refresh();
  });
}

for (const select of document.querySelectorAll("select[data-states]")) fillStates(select);
fillTradeSelect(document.querySelector("#existing-trade"), { translate: t });
bindTradeOther(document.querySelector("#existing-trade"), document.querySelector("#existing-trade-other-wrap"));
addCard(references, "#reference-template", "Reference {n}");
addCard(references, "#reference-template", "Reference {n}");
refreshReferences();
refreshEmployers();
applyStatic(document);

positionSelect.addEventListener("change", () => {
  otherWrap.hidden = positionSelect.value !== "Other";
});
addEmployer.addEventListener("click", () => {
  if (employers.children.length >= 3) return;
  addCard(employers, "#employer-template", "Employer {n}");
  refreshEmployers();
});
addReference.addEventListener("click", () => {
  if (references.children.length >= 3) return;
  addCard(references, "#reference-template", "Reference {n}");
  refreshReferences();
});
bindRepeats(employers, "Employer {n}", refreshEmployers);
bindRepeats(references, "Reference {n}", refreshReferences);

form.addEventListener("click", (event) => {
  const next = event.target.closest("[data-next]");
  const back = event.target.closest("[data-back]");
  if (next) advance();
  if (back && stepIndex > 0) showStep(stepIndex - 1);
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (stepIndex < STEPS.length - 1) advance();
  else submitApplication();
});
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,38}[a-z0-9]$/;
const existingPanel = document.querySelector("#existing-panel");
const existingAccount = document.querySelector("#existing-account");
const existingWaiting = document.querySelector("#existing-waiting");
const existingForm = document.querySelector("#existing-form");
const existingError = document.querySelector("#existing-error");
const existingRetry = document.querySelector("#existing-retry");
const existingResume = document.querySelector("#existing-resume");
const tabApplicant = document.querySelector("#tab-applicant");
const tabExisting = document.querySelector("#tab-existing");
const fieldErrors = {
  username: document.querySelector("#existing-username-error"),
  pin: document.querySelector("#existing-pin-error"),
  confirm: document.querySelector("#existing-confirm-error"),
  last4: document.querySelector("#existing-last4-error"),
  phone: document.querySelector("#existing-phone-error"),
};
let existingErrorKey = "";
let existingFieldKeys = {};
let existingSending = false;

function existingValue(id) {
  return document.querySelector(id).value.trim();
}

function last4Problem(value) {
  if (!value) return "";
  return /^\d{4}$/.test(value) ? "" : "Last 4 must be 4 numbers.";
}

function phoneProblem(value) {
  if (!value) return "";
  const digits = value.replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) return "Phone must be a 10-digit US phone number.";
  return "";
}

function usernameProblem(value) {
  if (!value) return "Enter a username.";
  if (!USERNAME_RE.test(value.toLowerCase())) {
    return "Usernames must be 3 to 40 characters: letters, numbers, dots, underscores, or hyphens, and must start and end with a letter or number.";
  }
  return "";
}

function fieldProblems() {
  const pin = document.querySelector("#existing-pin").value;
  const confirmPin = document.querySelector("#existing-confirm").value;
  return {
    username: usernameProblem(existingValue("#existing-username")),
    pin: newPinError(pin) || "",
    confirm: pin !== confirmPin ? "PIN and confirmation do not match." : "",
    last4: last4Problem(existingValue("#existing-last4")),
    phone: phoneProblem(existingValue("#existing-phone")),
  };
}

function paintFieldErrors(problems, { only } = {}) {
  existingFieldKeys = problems;
  for (const [name, node] of Object.entries(fieldErrors)) {
    if (only && name !== only) continue;
    const message = problems[name] || "";
    node.hidden = !message;
    node.textContent = message ? translateError(message) : "";
  }
}

function setExistingError(message) {
  existingErrorKey = message || "";
  existingError.hidden = !existingErrorKey;
  existingError.textContent = existingErrorKey ? translateError(existingErrorKey) : "";
}

function showExistingWaiting(statusText) {
  existingAccount.hidden = true;
  existingWaiting.hidden = false;
  document.querySelector("#existing-waiting-status").textContent = statusText ? translateError(statusText) : "";
}

function showApplicantTab() {
  tabApplicant.setAttribute("aria-selected", "true");
  tabExisting.setAttribute("aria-selected", "false");
  existingPanel.hidden = true;
  form.hidden = thanks.hidden ? false : form.hidden;
  if (thanks.hidden) {
    stepLabel.hidden = false;
    paintStep(stepIndex);
  }
}

function restoreAccountDraft() {
  const draft = readDraft();
  if (draft.username) document.querySelector("#existing-username").value = draft.username;
  if (draft.phone) document.querySelector("#existing-phone").value = draft.phone;
  applyTradeValue(
    document.querySelector("#existing-trade"),
    document.querySelector("#existing-trade-other"),
    document.querySelector("#existing-trade-other-wrap"),
    draft.trade === "Other" ? draft.tradeOther || "Other" : draft.trade || "",
  );
  existingResume.hidden = !(draft.username || draft.phone || draft.trade);
  if (draft.submitted || draft.w9Complete) showExistingWaiting("");
  else if (draft.packetSubmitted) {
    showExistingWaiting("");
    document.querySelector("#existing-w9").hidden = false;
  }
  return draft;
}

function showExistingTab() {
  tabApplicant.setAttribute("aria-selected", "false");
  tabExisting.setAttribute("aria-selected", "true");
  form.hidden = true;
  stepLabel.hidden = true;
  thanks.hidden = true;
  existingPanel.hidden = false;
  setError("");
  const draft = restoreAccountDraft();
  if (draft.hireUrl && !draft.w9Complete && !draft.submitted) location.replace(draft.hireUrl);
}

function saveAccountDraft() {
  writeDraft({
    username: existingValue("#existing-username"),
    phone: existingValue("#existing-phone"),
    trade: document.querySelector("#existing-trade").value,
    tradeOther: existingValue("#existing-trade-other"),
  });
}

function placeServerError(message) {
  const problems = { username: "", pin: "", confirm: "", last4: "", phone: "" };
  if (/taken/i.test(message)) problems.username = "Username is taken, try another.";
  else if (/last 4/i.test(message)) problems.last4 = message;
  else if (/pin/i.test(message)) problems.pin = message;
  else if (/phone/i.test(message)) problems.phone = message;
  else if (/username/i.test(message)) problems.username = message;
  const field = Object.values(problems).some(Boolean);
  paintFieldErrors(problems);
  setExistingError(field ? "" : message);
  existingRetry.hidden = false;
}

async function submitExisting() {
  if (existingSending) return;
  saveAccountDraft();
  const problems = fieldProblems();
  paintFieldErrors(problems);
  setExistingError("");
  if (Object.values(problems).some(Boolean)) {
    existingRetry.hidden = true;
    return;
  }
  existingSending = true;
  const button = document.querySelector("#existing-submit");
  button.disabled = true;
  existingRetry.hidden = true;
  try {
    const response = await fetch("/api/existing-employee", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        draftId: draftId(),
        phone: existingValue("#existing-phone"),
        last4: existingValue("#existing-last4"),
        username: existingValue("#existing-username"),
        pin: document.querySelector("#existing-pin").value,
        confirmPin: document.querySelector("#existing-confirm").value,
        trade: document.querySelector("#existing-trade").value,
        tradeOther: existingValue("#existing-trade-other"),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not set up the login.");
    writeDraft({
      hireUrl: data.hireUrl || "",
      statusToken: data.statusToken || "",
      submitted: Boolean(data.submitted),
    });
    document.querySelector("#existing-pin").value = "";
    document.querySelector("#existing-confirm").value = "";
    document.querySelector("#existing-last4").value = "";
    if (data.submitted || data.approved) {
      showExistingWaiting(data.approved ? "Your login is on. Sign in with your username and PIN." : "");
      return;
    }
    if (!data.hireUrl) throw new Error("Could not set up the login.");
    location.assign(data.hireUrl);
  } catch (error) {
    const network = error instanceof TypeError;
    placeServerError(network ? "We could not reach the office. Check your connection and try again." : error.message || "Could not set up the login.");
    button.disabled = false;
  } finally {
    existingSending = false;
  }
}

tabApplicant.addEventListener("click", () => {
  history.replaceState(null, "", "/apply");
  showApplicantTab();
});
tabExisting.addEventListener("click", () => {
  history.replaceState(null, "", "/apply#existing");
  showExistingTab();
});
const EXISTING_FIELDS = {
  "existing-username": "username",
  "existing-pin": "pin",
  "existing-confirm": "confirm",
  "existing-last4": "last4",
  "existing-phone": "phone",
};
existingForm.addEventListener("input", (event) => {
  if (["existing-username", "existing-phone", "existing-trade", "existing-trade-other"].includes(event.target.id)) saveAccountDraft();
  const name = EXISTING_FIELDS[event.target.id];
  if (!name) return;
  const problems = fieldProblems();
  if (!problems[name]) paintFieldErrors(problems, { only: name });
});
existingForm.addEventListener("focusout", (event) => {
  const name = EXISTING_FIELDS[event.target.id];
  if (!name) return;
  paintFieldErrors(fieldProblems(), { only: name });
});
existingForm.addEventListener("submit", (event) => {
  event.preventDefault();
  submitExisting();
});
existingRetry.addEventListener("click", () => submitExisting());

async function checkExistingStatus() {
  const token = readDraft().statusToken;
  const status = document.querySelector("#existing-waiting-status");
  const error = document.querySelector("#existing-waiting-error");
  error.hidden = true;
  if (!token) {
    error.hidden = false;
    error.textContent = translateError("Back to sign-in");
    return;
  }
  try {
    const response = await fetch(`/api/existing-employee/status?token=${encodeURIComponent(token)}`);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Could not set up the login.");
    document.querySelector("#existing-w9").hidden = Boolean(data.w9Complete);
    if (data.w9Complete) writeDraft({ w9Complete: true, submitted: true });
    if (data.state === "approved") {
      status.textContent = t("Your login is on. Sign in with your username and PIN.");
      return;
    }
    status.textContent = t("Still waiting. The office has not approved the login yet.");
  } catch (error) {
    const node = document.querySelector("#existing-waiting-error");
    node.hidden = false;
    node.textContent = error instanceof TypeError
      ? t("We could not reach the office. Check your connection and try again.")
      : translateError(error.message || "Could not set up the login.");
  }
}

document.querySelector("#existing-check").addEventListener("click", () => {
  checkExistingStatus();
});
document.querySelector("#existing-w9").addEventListener("click", () => {
  const hireUrl = readDraft().hireUrl;
  if (hireUrl) location.assign(hireUrl);
});

onLanguageChange(() => {
  const tradeSelect = document.querySelector("#existing-trade");
  const tradeOther = document.querySelector("#existing-trade-other");
  const keptTrade = tradeSelect.value;
  const keptOther = tradeOther.value;
  fillTradeSelect(tradeSelect, { translate: t });
  applyTradeValue(
    tradeSelect,
    tradeOther,
    document.querySelector("#existing-trade-other-wrap"),
    keptTrade === "Other" ? keptOther || "Other" : keptTrade,
  );
  paintStep(stepIndex);
  renumber(employers, "Employer {n}");
  renumber(references, "Reference {n}");
  if (errorKey) setError(errorKey);
  if (existingErrorKey) setExistingError(existingErrorKey);
  if (!submitButton.disabled) submitButton.textContent = t("Submit application");
  if (!thanks.hidden) renderThanks();
});
showStep(0);
if (location.hash === "#existing") showExistingTab();
window.addEventListener("hashchange", () => {
  if (location.hash === "#existing") showExistingTab();
  else showApplicantTab();
});
