import { applyStatic, onLanguageChange, t, translateError } from "./packet-i18n.js";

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

function refreshReferences() {
  const cards = references.querySelectorAll(".repeat-card");
  for (const card of cards) card.querySelector("[data-remove]").hidden = cards.length <= 2;
  addReference.hidden = cards.length >= 3;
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
  const people = readCards(references);
  if (people.length < 2) return "Add at least two references.";
  for (const [index, row] of people.entries()) {
    if (!row.name || !row.relationship || !row.company) return `Finish reference ${index + 1}.`;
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
    references: readCards(references),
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
onLanguageChange(() => {
  paintStep(stepIndex);
  renumber(employers, "Employer {n}");
  renumber(references, "Reference {n}");
  if (errorKey) setError(errorKey);
  if (!submitButton.disabled) submitButton.textContent = t("Submit application");
  if (!thanks.hidden) renderThanks();
});
showStep(0);
